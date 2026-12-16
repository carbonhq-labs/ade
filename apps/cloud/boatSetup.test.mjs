import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { boatDriver } from "./boat.mjs";
import { guestPath } from "./boatGuestFixture.mjs";
import { runStep } from "./boatSetupGuest.mjs";
import { proxy } from "./proxy.mjs";
import { checkGateway, probeServer } from "./runtime.mjs";
import { now, secret } from "./store.mjs";

function recipe(repo, initialize = "", refresh = "") {
  return { repo, branch: "", scripts: { initialize, refresh }, timeouts: { initialize: 3600, refresh: 30 },
    startup: [], lazy: false, commands: [] };
}

function fixture(t, arch) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "boat-setup-"));
  const PATH = guestPath(dir, arch);
  const mac = process.platform === "darwin";
  const image = join(dir, "snapshot");
  const processes = new Map();
  const tunnels = new Set();
  const calls = [];
  const routes = [];
  const logs = [];
  const heads = {};
  let count = 0, checks = 0, active;
  const state = { image, calls, routes, logs, heads, tunnels };
  const userKey = secret(), githubKey = secret(), modelKey = secret();
  function source(repo) {
    const path = join(dir, repo);
    mkdirSync(path, { recursive: true });
    const git = (...args) => execFileSync("git", args, { cwd: path, encoding: "utf8" }).trim();
    git("init", "-q", "-b", "main");
    git("init", "-q", "--bare", "-b", "main", path + ".git");
    git("remote", "add", "origin", path + ".git");
    mkdirSync(join(path, ".carbon"));
    writeFileSync(join(path, ".carbon/setup.json"), "{}");
    writeFileSync(join(path, ".carbon/initialize.sh"), "echo initialized");
    function push(file, contents, branch = "main") {
      writeFileSync(join(path, file), contents);
      git("add", ".");
      git("commit", "-qm", file);
      git("push", "-q", "origin", "HEAD:" + branch);
      return git("rev-parse", "HEAD");
    }
    heads[repo] = push(".gitignore", "prepared\n.env\n");
    return push;
  }
  async function forward(url, { headers, body, method }) {
    const { pathname, search } = new URL(url);
    assert.equal(headers.authorization, "Basic " + Buffer.from("x-access-token:" + githubKey).toString("base64"));
    routes.push(pathname);
    const result = execFileSync("git", ["http-backend"], {
      input: body, env: { PATH: process.env.PATH, GIT_PROJECT_ROOT: dir, GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: pathname, QUERY_STRING: search.slice(1), REQUEST_METHOD: method,
        CONTENT_TYPE: headers["content-type"] ?? "", CONTENT_LENGTH: String(body?.length ?? 0) },
    });
    const index = result.indexOf("\r\n\r\n");
    const type = /Content-Type: ([^\r]+)/i.exec(result.subarray(0, index).toString())[1];
    return new Response(result.subarray(index + 4), { headers: { "content-type": type } });
  }
  function tunnel(vm, remote, local, reverse) {
    if (reverse) active = local;
    const proc = { exitCode: null, kill() { tunnels.delete(proc); this.exitCode = 0; } };
    tunnels.add(proc);
    return proc;
  }
  function finish(pid) {
    const p = processes.get(pid);
    if (p?.running) p.child.kill("SIGTERM");
  }
  async function boat(...args) {
    calls.push(args);
    const [op, vm, flag, id] = args;
    assert(!args.some(a => [userKey, githubKey, modelKey, state.machine.gatewayToken].some(k => k && a.includes(k))));
    if (op === "new") {
      const home = state.home = join(dir, "bx_" + ++count);
      if (args.includes("--from")) cpSync(image, home, { recursive: true });
      else mkdirSync(home);
      mkdirSync(join(home, "tmp"), { recursive: true });
      return JSON.stringify({ event: "ready", id: "bx_" + count });
    }
    const HOME = state.home;
    const env = { HOME, PATH };
    const proc = mac ? join(HOME, "tmp/proc") : "/proc";
    const guest = arg => arg.replaceAll("/tmp/", HOME + "/tmp/").replace("/home/user/", HOME + "/")
      .replace('"/proc"', JSON.stringify(proc));
    if (op === "files") {
      assert.equal(vm, "put");
      return copyFileSync(id, guest(args[4]));
    }
    if (op === "snapshot") {
      if (vm === "rm") return rmSync(image, { recursive: true });
      assert.equal(tunnels.size, 0);
      assert(!existsSync(join(HOME, ".carbon-gateway")));
      assert(!existsSync(join(HOME, "tmp/.carbon-env")));
      return cpSync(HOME, image, { recursive: true, filter: p => p !== join(HOME, "tmp") });
    }
    if (op === "resume") return;
    assert.equal(op, "exec");
    if (flag === "--status") {
      if (state.lost) throw new Error("status unavailable");
      state.onStatus?.();
      const { running, exitCode, stdout } = processes.get(id);
      return JSON.stringify({ running, exitCode, stdout });
    }
    if (flag === "--kill") return finish(id);
    if (args.includes(probeServer)) return JSON.stringify({ stdout: state.warm ? "warm" : "cold" });
    if (args.includes(checkGateway)) {
      const response = await fetch(`http://127.0.0.1:${active}/health`,
        { headers: { Authorization: "Bearer " + state.machine.gatewayToken } });
      return JSON.stringify({ stdout: "a".repeat(64) + " " + await response.text() });
    }
    if (args.some(a => a.includes("carbonhq.sh/install.sh"))) {
      mkdirSync(join(HOME, ".local/bin"), { recursive: true });
      return writeFileSync(join(HOME, ".local/bin/carbon-serve"), '#!/bin/sh\nprintf %s "$MY_VALUE" > "$HOME/received"', { mode: 0o700 });
    }
    const [bin, ...argv] = args.slice(args.indexOf("--") + 1).map(a => guest(a).replaceAll("127.0.0.1:7412", "127.0.0.1:" + active));
    if (flag === "--detach" && args.includes("--json")) {
      assert.equal(tunnels.size, 0);
      const child = spawn(bin, argv, { env, stdio: ["ignore", "pipe", "pipe"] });
      const status = { child, running: true, stdout: "" };
      processes.set(String(child.pid), status);
      if (mac && args.includes(runStep) && args.at(-1)) {
        const entry = join(proc, String(child.pid));
        mkdirSync(entry, { recursive: true });
        child.once("exit", () => rmSync(entry, { recursive: true, force: true }));
        writeFileSync(join(entry, "environ"), `CARBON_BOOT=${args.at(-1)}\0`);
      }
      child.stdout.on("data", chunk => { status.stdout += chunk; });
      child.on("close", code => Object.assign(status, { running: false, exitCode: code }));
      return JSON.stringify({ processId: child.pid });
    }
    const result = await promisify(execFile)(bin, argv, { env, timeout: 10000 });
    if (mac && bin === "sh" && argv.at(-4) === "fresh") {
      const cwd = join(HOME, argv.at(-3));
      for (const key of ["core.ignorecase", "core.precomposeunicode"]) {
        try { execFileSync("git", ["config", "--local", "--unset-all", key], { cwd, env }); }
        catch (e) { if (e.status !== 5) throw e; }
      }
    }
    return args.includes("--json") ? JSON.stringify(result) : result.stdout.trim();
  }
  const driver = boatDriver(forward, boat, tunnel, { initialize: () => "session", async rpc() {} });
  async function start(repositories, options = {}, overrides = {}) {
    const config = { repositories, variables: { MY_VALUE: userKey }, version: 1, snapshot: "snapshot-1",
      log: line => logs.push(line), checkpoint: () => { checks++; return now() + 600; }, ...options };
    if (config.build) config.heads = heads;
    const m = state.machine = { id: randomUUID(), project: "p", creator: "owner", harness: "claude_code",
      size: "small", config, ...overrides };
    const answer = await driver.start(m, repositories[0].repo, now() + 60,
      () => { assert(!config.build); return modelKey; }, vm => { m.provider = vm; }, () => githubKey);
    driver.forget(m.id);
    assert(checks > 0);
    return answer;
  }
  t.after(() => {
    driver.close();
    for (const id of processes.keys()) finish(id);
    rmSync(dir, { recursive: true, force: true });
  });
  return Object.assign(state, { source, start, driver, userKey, read: file => readFileSync(join(state.home, file), "utf8") });
}

test("an unsupported guest architecture is rejected before setup", async t => {
  const f = fixture(t, "aarch64");
  await assert.rejects(f.start([recipe("")]), /Machine architecture/);
  assert(!existsSync(join(f.home, "project")));
});

test("bake, inspect an independent restore, and update only the repositories that moved", async t => {
  const f = fixture(t);
  const push = f.source("owner/main");
  f.source("owner/other");
  f.source("owner/lazy");
  const primary = recipe("owner/main", `
    test -z "$MY_VALUE"
    test -d "$HOME/repos/owner/other/.git"
    echo initialized >> prepared
    mkdir -p "$HOME/.carbon"
    echo stale > "$HOME/.carbon/serve-token"
    echo stale > "$HOME/.bash_history"
    echo stale > "$HOME/.git-credentials"`, "echo refreshed >> prepared");
  primary.startup = [{ command: 'printf %s "$MY_VALUE" > "$HOME/startup"', timeout: 10 }];
  const other = recipe("owner/other", "echo other > prepared", "exit 1");
  const repos = [primary, other];
  assert.equal(await f.start(repos, { build: "bake" }), "build");
  for (const file of [".carbon", ".bash_history", ".git-credentials", ".carbon-gateway", "startup"]) {
    assert(!existsSync(join(f.image, file)));
  }
  assert(f.routes.some(r => r.startsWith("/owner/main.git/")));
  assert(f.routes.some(r => r.startsWith("/owner/other.git/")));
  const baked = f.home;
  const routes = f.routes.length;
  assert.equal(await f.start(repos, { build: "verify", restore: true }), "build");
  assert.notEqual(f.home, baked);
  assert.equal(f.read("startup"), "");
  assert.equal(f.routes.length, routes);
  assert.equal(f.tunnels.size, 0);
  assert.equal(f.read("project/prepared"), "initialized\n");
  assert.equal(f.read("project/.carbon/setup.json"), "{}");
  const lazy = { ...recipe("owner/lazy", "echo lazy > prepared"), lazy: true };
  assert.equal(await f.start([...repos, lazy], { restore: true }), "session");
  assert.equal(f.read("project/prepared"), "initialized\n");
  assert.equal(f.read("repos/owner/lazy/prepared"), "lazy\n");
  assert.equal(f.read("startup"), f.userKey);
  assert.equal(f.read("received"), f.userKey);
  assert.equal(statSync(join(f.home, "tmp/.carbon-env")).mode & 0o777, 0o600);
  const head = push("source", "new", "feature");
  const callbacks = [];
  await f.start(repos, { restore: true }, { branch: "feature", onCheckout: info => callbacks.push(info) });
  assert.deepEqual(callbacks, [{ base: "feature", baseSha: head }]);
  assert.equal(f.read("project/prepared"), "initialized\nrefreshed\n");
  assert.equal(f.read("repos/owner/other/prepared"), "other\n");
  push("pnpm-lock.yaml", "new");
  primary.scripts.refresh = "";
  await f.start(repos, { restore: true });
  assert.equal(f.read("project/prepared"), "initialized\ninitialized\n");
  assert(f.logs.some(line => line.startsWith("refresh owner/main: passed")));
  assert(!f.logs.join().includes(f.userKey));
  await f.driver.removeSnapshot("snapshot-1");
  assert(!existsSync(f.image));
  assert.deepEqual(f.calls.at(-1), ["snapshot", "rm", "snapshot-1"]);
});

test("refuse a bad pin, changed owner, dirty checkout, or credential-bearing restore before contacting GitHub", async t => {
  const f = fixture(t);
  f.source("acme/repo");
  const repos = [recipe("acme/repo")];
  await f.start(repos, { build: "bake" });
  const routes = f.routes.length;
  f.heads["acme/repo"] = "a".repeat(40);
  await assert.rejects(f.start(repos, { build: "verify", restore: true }), /inspection/);
  await assert.rejects(f.start(repos, { restore: true }, { creator: "someone" }), { restoreFailed: true });
  writeFileSync(join(f.image, ".carbon-env"), "leak");
  await assert.rejects(f.start(repos, { restore: true }), { restoreFailed: true });
  rmSync(join(f.image, ".carbon-env"));
  writeFileSync(join(f.image, "project/.env"), "private");
  await assert.rejects(f.start(repos, { restore: true }), { restoreFailed: true });
  rmSync(join(f.image, "project/.env"));
  writeFileSync(join(f.image, "project/.carbon/serve-token"), "private");
  await assert.rejects(f.start(repos, { restore: true }), { restoreFailed: true });
  rmSync(join(f.image, "project/.carbon/serve-token"));
  writeFileSync(join(f.image, "project/.gitignore"), "modified\n");
  await assert.rejects(f.start(repos, { restore: true }), { restoreFailed: true });
  assert.equal(f.routes.length, routes);
  assert.equal(f.tunnels.size, 0);
});

test("a clone-only proxy refuses inference and revocation wins over an in-flight credential lookup", async t => {
  const requested = Promise.withResolvers(), token = Promise.withResolvers();
  let forwarded = 0;
  const gateway = await proxy(null, now() + 60, () => { forwarded++; }, null, {
    repo: "owner/name", credential(repo) { requested.resolve(repo); return token.promise; },
  });
  t.after(() => gateway.close());
  const post = path => fetch(`http://127.0.0.1:${gateway.port}${path}`, {
    method: "POST", headers: { authorization: "Bearer " + gateway.token }, body: '{"model":"claude-sonnet-4"}',
  });
  assert.equal((await post("/v1/messages")).status, 403);
  const answer = post("/repo.git/git-upload-pack");
  assert.equal(await requested.promise, "owner/name");
  gateway.finishClone();
  token.resolve(secret());
  assert.equal((await answer).status, 403);
  assert.equal(forwarded, 0);
});

test("a changed branch cannot bake against an old pin, and missing initialization forces fresh dependency setup", async t => {
  const f = fixture(t);
  const push = f.source("owner/repo");
  const repos = [recipe("owner/repo")];
  await f.start(repos, { build: "bake" });
  push("Cargo.lock", "changed");
  let notified = false;
  await assert.rejects(f.start(repos, { restore: true }, { onCheckout: () => { notified = true; } }), { restoreFailed: true });
  assert(!notified);
  await assert.rejects(f.start(repos, { build: "bake" }), /Checkout/);
  assert.equal(f.calls.filter(([op]) => op === "snapshot").length, 1);
  assert.equal(f.tunnels.size, 0);
});

test("a failed refresh or startup is not a reason to automatically retry from fresh", async t => {
  const f = fixture(t);
  const push = f.source("owner/main");
  const repo = recipe("owner/main", "", "exit 1");
  repo.startup.push({ command: "exit 1", timeout: 1 });
  await f.start([repo], { build: "bake" });
  await assert.rejects(f.start([repo], { restore: true }), e => !e.restoreFailed && /Startup/.test(e.message));
  push("source", "updated");
  await assert.rejects(f.start([repo], { restore: true }), e => !e.restoreFailed && /refresh/.test(e.message));
  assert.equal(f.calls.filter(args => args.includes("--detach")).length, 2);
});

test("ordered startup waits for a listening service, skips warm reconnect, and reloads a changed environment", async t => {
  const f = fixture(t);
  const socket = createServer().listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const repo = recipe("");
  repo.startup = [
    { command: `sleep 0.3; exec python3 -m http.server ${port} --bind 127.0.0.1`, port, timeout: 10 },
    { command: `curl -fsS http://127.0.0.1:${port}/input > output; echo started >> times`, timeout: 10 },
  ];
  await f.start([repo], { files: [{ path: "input", content: Buffer.from("copied").toString("base64") }] });
  assert.equal(f.read("project/output"), "copied");
  const { id, provider, gatewayToken } = f.machine;
  const resumed = { id, provider, gatewayToken, session: "session" };
  f.warm = true;
  await f.start([repo], {}, resumed);
  assert.equal(f.read("project/times"), "started\n");
  await f.start([repo], { reload: true, variables: {} }, resumed);
  assert.equal(f.read("project/times"), "started\nstarted\n");
  assert.equal(f.read("received"), "");
  assert.equal(f.read("tmp/.carbon-env"), "{}");
});

test("failed commands, readiness timeout and uncertain status do not replay, bake or leak output", async t => {
  const f = fixture(t);
  const repo = recipe("", "echo private-output >&2; exit 2");
  await assert.rejects(f.start([repo], { build: "bake" }), /initialize/);
  assert(!existsSync(f.image));
  repo.scripts.initialize = "";
  repo.startup = [{ command: 'echo "$MY_VALUE"; sleep 10', timeout: 1, port: 1 }];
  await assert.rejects(f.start([repo]), /Startup/);
  f.lost = true;
  await assert.rejects(f.start([repo]), /Startup/);
  assert.equal(f.calls.filter(args => args.includes("--detach")).length, 3);
  assert(f.calls.some(args => args.includes("--kill")));
  assert(!f.logs.join().includes("private-output"));
  assert(!f.logs.join().includes(f.userKey));
});

test("a lost lease kills the running setup command and does not launch the following phase", async t => {
  const f = fixture(t);
  t.mock.timers.enable({ apis: ["setInterval"] });
  let revoked = false;
  f.onStatus = () => {
    revoked = true;
    t.mock.timers.tick(30_000);
  };
  await assert.rejects(f.start([recipe("", "sleep 60")], {
    build: "bake",
    checkpoint() {
      if (revoked) throw new Error("reservation expired");
      return now() + 60;
    },
  }), /reservation expired/);
  assert.equal(f.calls.filter(args => args.includes("--kill")).length, 1);
  assert(!existsSync(f.image));
});
