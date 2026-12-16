import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { boatDriver } from "./boat.mjs";
import { checkGateway, probeServer } from "./runtime.mjs";
import { now, secret } from "./store.mjs";

function sandbox(t) {
  const HOME = mkdtempSync(join(tmpdir(), "boat-test-"));
  t.after(() => rmSync(HOME, { recursive: true, force: true }));
  mkdirSync(join(HOME, "project"));
  return { HOME, PATH: process.env.PATH };
}

async function fixture(t) {
  const env = sandbox(t);
  const m = { id: "task", kind: "task", project: "project", size: "small", gatewayToken: secret(), deadline: now() + 100 };
  const key = secret();
  const credential = () => key;
  const server = createServer(socket => socket.end());
  let port;
  const stopServer = () => new Promise(resolve => server.close(resolve));
  t.after(stopServer);
  mkdirSync(join(env.HOME, ".carbon"));
  writeFileSync(join(env.HOME, ".carbon/serve-token"), "a".repeat(64));
  mkdirSync(join(env.HOME, ".local/bin"), { recursive: true });
  writeFileSync(join(env.HOME, ".local/bin/carbon-serve"), `#!/bin/sh
    test "$ANTHROPIC_AUTH_TOKEN" = "$(cat "$HOME/.carbon-gateway")" && test "$*" = "--port 7317"`, { mode: 0o700 });
  const calls = [];
  const tunnels = [];
  const state = {};
  function tunnel(vm, remote, local, reverse) {
    assert.equal(vm, "bx_test");
    assert.equal(remote, reverse ? 7412 : 7317);
    if (reverse) state.base = "http://127.0.0.1:" + local;
    const proc = { exitCode: null, kill() { this.exitCode = 0; } };
    tunnels.push(proc);
    return proc;
  }
  async function boat(...args) {
    assert(!args.some(arg => arg.includes(m.gatewayToken) || arg.includes(key)));
    calls.push(args);
    const [op, vm] = args;
    if (op === "new") return JSON.stringify({ event: "ready", id: "bx_test" });
    if (op === "files") {
      assert.deepEqual(args.slice(1, 3), ["put", "bx_test"]);
      assert.equal(args[4], "/home/user/.carbon-gateway");
      return copyFileSync(args[3], join(env.HOME, ".carbon-gateway"));
    }
    assert.equal(vm, "bx_test");
    if (op === "extend" && state.fail) throw new Error("extend refused");
    if (op !== "exec") return;
    if (args.includes("--detach")) {
      const [bin, ...argv] = args.slice(args.indexOf("--") + 1);
      await promisify(execFile)(bin, argv, { env });
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      port = server.address().port;
    } else if (args.includes(probeServer) || args.includes(checkGateway)) {
      if (args.includes(probeServer) && state.noProbe) return JSON.stringify({ stdout: "" });
      if (state.badGateway) return JSON.stringify({ stdout: "a".repeat(64) + " stale" });
      const script = args.at(-1).replace("7412", new URL(state.base).port).replace("7317", String(port));
      return JSON.stringify(await promisify(execFile)("python3", ["-c", script], { env, timeout: 3000 }));
    } else if (args.some(arg => arg.includes("git remote"))) {
      const response = await fetch(state.base + "/repo.git/git-upload-pack", {
        method: "POST", headers: { authorization: "Bearer " + args.at(-1) },
      });
      assert.equal(response.status, 200);
    }
  }
  const api = {
    async initialize() { calls.push(["initialize"]); return "session"; },
    async rpc(conn, method) { assert.equal(conn.token, "a".repeat(64)); assert.equal(method, "atom_list"); },
    pulse: () => ({ queued: true }),
    chat: (_, machine, ...args) => [machine.id, ...args],
    control: (_, machine, ...args) => [machine.id, ...args],
  };
  const driver = boatDriver(async (url, { headers }) => {
    if (!url.startsWith("https://github.com/")) assert.equal(headers["x-api-key"], key);
    return new Response("ok");
  }, boat, tunnel, api);
  t.after(() => driver.close());
  const start = () => driver.start(m, "owner/repo", m.deadline, credential, vm => { m.provider = vm; }, () => "fixture");
  m.session = await start();
  const post = async (path = "/v1/messages", token = m.gatewayToken) => {
    const response = await fetch(state.base + path, {
      method: "POST", body: JSON.stringify({ model: "claude-sonnet-4" }), headers: { authorization: "Bearer " + token },
    });
    await response.text();
    return response.status;
  };
  return { driver, m, calls, tunnels, state, start, stopServer, credential, post };
}

test("extend sets the remaining TTL from now and only a successful extension moves the proxy deadline", async t => {
  let time = now();
  t.mock.method(Date, "now", () => time * 1000);
  const { driver, m, state, calls, post } = await fixture(t);
  time += 50;
  state.fail = true;
  await assert.rejects(driver.renew(m, time + 300), /refused/);
  assert.deepEqual(calls.at(-1), ["extend", m.provider, "--ttl", "300"]);
  time = m.deadline;
  assert.equal(await post(), 403);
  state.fail = false;
  await driver.renew(m, time + 180);
  assert.deepEqual(calls.at(-1), ["extend", m.provider, "--ttl", "180"]);
  assert.equal(await post(), 200);
  time += 180;
  assert.equal(await post(), 403);
  const count = calls.length;
  for (const until of [time, time - 1, Infinity, NaN, time + 2592001]) await assert.rejects(driver.renew(m, until));
  assert.equal(calls.length, count);
});

test("a new Boat window replenishes the request allowance, but failed or repeated extensions do not", async t => {
  const { driver, m, credential, post, state } = await fixture(t);
  await driver.reconnect(m, credential);
  for (let i = 0; i < 600; i++) assert.equal(await post(), 200);
  assert.equal(await post(), 429);
  await driver.renew(m, m.deadline);
  assert.equal(await post(), 429);
  state.fail = true;
  await assert.rejects(driver.renew(m, m.deadline + 60));
  assert.equal(await post(), 429);
  state.fail = false;
  await driver.renew(m, m.deadline + 60);
  assert.equal(await post(), 200);
});

test("warm resume and reconnect reuse the session and verify new tunnels without restoring checkout access", async t => {
  const { m, driver, tunnels, calls, state, credential, start, post } = await fixture(t);
  assert.equal(await post("/repo.git/git-upload-pack"), 403);
  driver.forget(m.id);
  calls.length = 0;
  assert.equal(await start(), m.session);
  assert.deepEqual(calls.map(args => args[0]), ["resume", "exec", "exec"]);
  assert(calls[1].includes(probeServer) && calls[2].includes(checkGateway));
  assert.equal(await post(), 200);
  tunnels.at(-1).kill();
  assert(!driver.connected(m.id));
  calls.length = 0;
  assert.equal(await driver.reconnect(m, credential), m.session);
  assert(driver.connected(m.id));
  assert(tunnels.slice(0, -2).every(proc => proc.exitCode === 0));
  assert.equal(calls.length, 1);
  assert(calls[0].includes(checkGateway));
  assert.equal(await post(), 200);
  assert.equal(await post("/repo.git/git-upload-pack"), 403);
  assert.equal(await post("/v1/messages", secret()), 403);
  assert.deepEqual(driver.pulse(m), { queued: true });
  assert.deepEqual(driver.chat(m, "go", "child", "queue"), [m.id, "go", "child", "queue"]);
  assert.deepEqual(driver.control(m, "child", { action: "stop" }), [m.id, "child", { action: "stop" }]);
  driver.close();
  state.badGateway = true;
  await assert.rejects(driver.reconnect(m, credential), /authenticate/);
  assert(!driver.connected(m.id));
  assert(tunnels.every(proc => proc.exitCode === 0));
  assert(calls.every(args => args.includes(checkGateway)));
});

test("cold resume starts Carbon once but never repeats installation or the initial task", async t => {
  const { driver, m, calls, start, stopServer, state } = await fixture(t);
  driver.forget(m.id);
  await stopServer();
  calls.length = 0;
  assert.equal(await start(), m.session);
  assert.equal(calls.filter(args => args.includes("--detach")).length, 1);
  assert.deepEqual(calls.map(args => args[0]), ["resume", "exec", "files", "exec", "exec"]);
  driver.forget(m.id);
  state.noProbe = true;
  calls.length = 0;
  await assert.rejects(start(), /check the machine/);
  assert(!driver.connected(m.id));
  assert.deepEqual(calls.map(args => args[0]), ["resume", "exec"]);
  m.session = null;
  await assert.rejects(start(), /incomplete/);
  assert.equal(calls.length, 2);
});

test("only the provider state confirms expiry, including Boat's archived spelling", async () => {
  let state;
  const calls = [];
  const driver = boatDriver(undefined, async (op, vm) => {
    calls.push(op);
    assert.equal(vm, "bx_test");
    if (!state) throw new Error("offline");
    if (op === "stop") state = "archived";
    return JSON.stringify({ sandbox: { state, archiveAfter: new Date(0).toISOString() } });
  });
  const m = { provider: "bx_test" };
  for (state of ["ready", "idle", "running"]) assert.equal((await driver.providerInfo(m)).state, "running");
  for (state of ["archived", "stopped"]) assert.deepEqual(await driver.providerInfo(m), { state: "stopped", deadline: 0 });
  for (state of ["archiving", "stopping", "error", null]) assert.equal((await driver.providerInfo(m)).state, "unknown");
  state = "running";
  calls.length = 0;
  await driver.stop(m);
  await driver.stop(m);
  assert.deepEqual(calls, ["info", "stop", "info", "info"]);
});

test("detached jobs run in the right directory with bounded output, a hard timeout and an opaque process handle", async t => {
  const env = sandbox(t);
  if (spawnSync("sh", ["-c", "command -v timeout"], { env }).status !== 0) {
    writeFileSync(join(env.HOME, "timeout"), `#!/usr/bin/env python3
import os, signal, subprocess, sys
assert sys.argv[1:3] == ["-s", "KILL"]
child = subprocess.Popen(sys.argv[4:], start_new_session=True)
try:
    sys.exit(child.wait(timeout=int(sys.argv[3])))
except subprocess.TimeoutExpired:
    os.killpg(child.pid, signal.SIGKILL)
    child.wait()
    sys.exit(137)
`, { mode: 0o700 });
    env.PATH = env.HOME + ":" + env.PATH;
  }
  const m = { provider: "bx_test", project: "project", gatewayToken: secret() };
  let status;
  const driver = boatDriver(undefined, async (op, vm, ...args) => {
    assert.equal(op, "exec");
    assert.equal(vm, m.provider);
    assert(args.includes("--json"));
    if (args.includes("--detach")) {
      const [bin, ...argv] = args.slice(args.indexOf("--") + 1);
      const result = spawnSync(bin, argv, { env, encoding: "utf8", timeout: 3000 });
      assert.ifError(result.error);
      status = { running: false, exitCode: result.status, stdout: result.stdout, stderr: result.stderr };
      return JSON.stringify({ processId: 1234 });
    }
    assert.equal(args[1], "1234");
    if (args[0] === "--status") return JSON.stringify(status);
    assert.equal(args[0], "--kill");
    status.running = false;
  });
  const id = await driver.startJob(m, "pwd; echo failed >&2; exit 7", 30);
  assert.equal(id, "1234");
  assert.deepEqual(await driver.jobStatus(m, id), { running: false, exitCode: 7, output: env.HOME + "/project\nfailed\n" });
  await driver.startJob({ ...m, project: null }, "pwd; head -c 100000 /dev/zero; echo complete >&2", 30);
  assert(status.stdout.startsWith(env.HOME + "\n"));
  assert(status.stdout.length <= 65536);
  const { output } = await driver.jobStatus(m, id);
  assert.equal(output.length, 32768);
  assert(output.endsWith("complete\n"));
  assert.equal(status.exitCode, 0);
  await driver.startJob(m, "trap '' TERM; sleep 20", 1);
  assert.notEqual(status.exitCode, 0);
  status = { running: true, stdout: m.gatewayToken };
  assert.deepEqual(await driver.jobStatus(m, id), { running: true, exitCode: null, output: "[redacted]" });
  await driver.cancelJob(m, id);
  assert(!status.running);
  await assert.rejects(driver.jobStatus(m, "--bad"));
  await assert.rejects(driver.cancelJob(m, "0"));
  await assert.rejects(driver.startJob(m, "test", 0));
});
