import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { now, secret } from "./store.mjs";
import { service } from "./service.mjs";
import { previews } from "./previews.mjs";
import { boatDriver } from "./boat.mjs";
import { probeServer, checkGateway } from "./runtime.mjs";

const checkpoint = { head: "a".repeat(40), changes: [{ path: "new.txt", original: null, content: "b2s=" }],
  title: "Work", history: [{ payload: { type: "user_message", text: "Hello" } }], harness: "claude_code" };

async function fixture(t, options = {}) {
  let databaseUrl, drop;
  const host = process.env.CARBON_TEST_PG_SOCKET;
  if (host) {
    assert(host.startsWith("/"));
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const name = "tools_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + name);
    databaseUrl = "postgres:///" + name + "?host=" + encodeURIComponent(host);
    drop = async () => {
      try { await admin.query("DROP DATABASE " + name); }
      finally { await admin.end(); }
    };
  }
  const calls = [];
  const appServer = createServer((req, res) => {
    calls.push(req.headers);
    res.end("private app");
  }).listen(0, "127.0.0.1");
  await once(appServer, "listening");
  const driver = {
    setup: true, requiresModel: true,
    async start(m, repo, deadline, key, save) {
      await save("bx_test");
      if (m.session) calls.push(m.config.restartPorts);
      return m.session ?? "first";
    },
    async stop() {},
    async pulse() { return {}; },
    async chat(m) { return { messages: [{ role: "user", text: m.session }] }; },
    async inspect(m, data) { calls.push(data.op); return { text: "example" }; },
    async previewPort() { return appServer.address().port; },
    async capture() { return checkpoint; },
    async restore() { calls.push("restore"); return "second"; },
    ...options,
  };
  const app = await service({ url: "http://127.0.0.1:4719", file: ":memory:", databaseUrl, origins: ["tauri://localhost"],
    authSecret: secret(), polar: {}, driver, previewGateway: config => previews({ ...config, domain: "apps.example.test" }) });
  const { store, server, previewServer } = app;
  t.after(async () => { appServer.close(); await app.close(); await drop?.(); });
  for (const listener of [server, previewServer].filter(Boolean)) {
    listener.listen(0, "127.0.0.1");
    await once(listener, "listening");
  }
  let workspace, id;
  async function user(name) {
    let token;
    async function call(action, data = {}, status = 200) {
      const body = token ? { workspace, id, ...data } : data;
      const res = await fetch(`http://127.0.0.1:${server.address().port}/${action}`, {
        method: "POST", headers: { "content-type": "application/json", origin: "tauri://localhost",
          ...(token && { authorization: "Bearer " + token }) }, body: JSON.stringify(body),
      });
      const result = await res.json();
      assert.equal(res.status, status, `${action}: ${res.status} ${result.message ?? ""}`);
      token ??= res.headers.get("set-auth-token");
      return result;
    }
    const { user } = await call("api/auth/sign-up/email", { name, email: name + "@example.test", password: secret() });
    return { uid: user.id, call };
  }
  const owner = await user("owner");
  const guest = await user("guest");
  workspace = (await owner.call("workspace", { name: "Studio" })).id;
  await store.run("UPDATE workspaces SET plan='plus',period=?,expires=?", now(), now() + 86400);
  await store.run("INSERT INTO members VALUES(?,?)", workspace, guest.uid);
  const { id: project } = await owner.call("project", { repo: "studio/web", audience: "workspace" });
  if (!driver.disabled) {
    await owner.call("connect", { provider: "github", key: secret() });
    await owner.call("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
    id = (await owner.call("create", { project, size: "small", kind: "task", name: "Test" })).id;
  }
  function browse(url, cookie, body) {
    const { host, origin } = new URL(url);
    return new Promise((resolve, reject) => {
      const req = request({ hostname: "127.0.0.1", port: previewServer.address().port, path: body ? "/_carbon/redeem" : "/",
        method: body ? "POST" : "GET", headers: { host, origin, cookie: cookie ?? "", authorization: "ignored" } }, res => {
        let text = "";
        res.on("data", chunk => { text += chunk; });
        res.on("end", () => resolve({ text, status: res.statusCode, policy: res.headers["referrer-policy"],
          cookie: res.headers["set-cookie"]?.[0].split(";")[0] }));
      });
      req.on("error", reject);
      req.end(body);
    });
  }
  async function open(who, link) {
    const { url } = await who.call("previewOpen", { preview: link.id });
    const ticket = new URL(url).hash.slice(1);
    const result = await browse(link.url, null, ticket);
    assert.equal(result.status, 204, result.text);
    assert.equal((await browse(link.url, null, ticket)).status, 401);
    return result.cookie;
  }
  return { owner, guest, calls, browse, open, driver, store, workspace, id, project, fleet: app.fleet };
}

test("app responses preserve the origin for same-origin form posts", async t => {
  const { owner, open, browse } = await fixture(t);
  await owner.call("previewCreate", { port: 4000 });
  const [link] = await owner.call("previewList");
  const cookie = await open(owner, link);
  assert.equal((await browse(link.url, cookie)).policy, "same-origin");
});

test("stable links require a current session and both grants, survive wake and revoke immediately", async t => {
  const { owner, guest, calls, browse, open, project, store } = await fixture(t);
  for (const port of [22, 7317, 7412, 99999]) await owner.call("previewCreate", { port }, 400);
  await owner.call("previewCreate", { port: 3000 });
  const [link] = await owner.call("previewList");
  assert.equal(link.shared, false);
  assert.equal((await browse(link.url)).status, 401);
  const cookie = await open(owner, link);
  assert.equal((await browse(link.url, cookie)).text, "private app");
  assert.equal(calls[0].cookie, undefined);
  assert.equal(calls[0].authorization, undefined);
  await owner.call("stop");
  assert.equal((await browse(link.url, cookie)).status, 409);
  await owner.call("resume");
  assert.deepEqual(calls.at(-1), [3000]);
  assert.equal((await browse(link.url, cookie)).status, 200);
  assert.deepEqual(await owner.call("previewList"), [link]);
  const preview = link.id;
  await owner.call("share", { audience: "workspace", users: [] });
  await guest.call("previewOpen", { preview }, 403);
  await guest.call("previewShare", { preview, shared: true }, 403);
  await owner.call("previewShare", { preview, shared: true });
  const invited = await open(guest, link);
  assert.equal((await browse(link.url, invited)).status, 200);
  await owner.call("share", { id: project, audience: "private", users: [] });
  assert.equal((await browse(link.url, invited)).status, 403);
  await owner.call("share", { id: project, audience: "workspace", users: [] });
  await owner.call("share", { audience: "private", users: [] });
  assert.equal((await browse(link.url, invited)).status, 403);
  await owner.call("share", { audience: "workspace", users: [] });
  await owner.call("remove", { member: guest.uid });
  assert.equal((await browse(link.url, invited)).status, 403);
  await guest.call("read", {}, 403);
  await guest.call("machineInspect", { op: "open" }, 403);
  await store.run(`DELETE FROM "session" WHERE "userId"=?`, guest.uid);
  assert.equal((await browse(link.url, invited)).status, 401);
  const renewed = await open(owner, link);
  await owner.call("previewRevoke", { preview });
  assert.equal((await browse(link.url, renewed)).status, 401);
  assert.deepEqual(await owner.call("previewList"), []);
});

test("only owners inspect and only private settled tasks accept verified handoffs", async t => {
  const { owner, guest, driver, calls } = await fixture(t);
  await owner.call("share", { audience: "workspace", users: [] });
  for (const op of ["open","read","input","file","diff","desktop","browser"]) await guest.call("machineInspect", { op }, 403);
  assert.deepEqual(calls, []);
  await owner.call("machineInspect", { op: "file", path: "demo.txt" });
  assert.deepEqual(calls, ["file"]);
  await owner.call("handoffCapture", {}, 409);
  await owner.call("share", { audience: "private", users: [] });
  assert.deepEqual(await owner.call("handoffCapture"), checkpoint);
  await owner.call("previewCreate", { port: 3000 });
  const restore = { expectedSession: "first", checkpoint };
  await owner.call("handoffRestore", { ...restore, checkpoint: { ...checkpoint, changes: [{ path: ".env" }] } }, 400);
  driver.pulse = async () => ({ working: true });
  await owner.call("handoffRestore", restore, 409);
  driver.pulse = async () => ({});
  assert.deepEqual(await owner.call("handoffRestore", restore), { session: "second" });
  await owner.call("handoffRestore", restore, 409);
  assert.deepEqual(calls, ["file", "restore"]);
  assert.deepEqual(await owner.call("previewList"), []);
  assert.equal((await owner.call("handoffHistory", { session: "first" })).messages[0].text, "first");
  await owner.call("handoffHistory", { session: "elsewhere" }, 404);
  assert.equal((await owner.call("read")).messages[0].text, "second");
});

test("a share racing an inbound checkpoint cannot expose the restored checkout", async t => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const { owner, guest } = await fixture(t, {
    async restore() {
      entered.resolve();
      await release.promise;
      return "second";
    },
  });
  const moving = owner.call("handoffRestore", { expectedSession: "first", checkpoint });
  await entered.promise;
  try {
    await owner.call("share", { audience: "workspace", users: [] }, 409);
  } finally {
    release.resolve();
    await moving;
  }
  await guest.call("read", {}, 403);
  assert.equal((await owner.call("read")).messages[0].text, "second");
});

test("lost restore acknowledgement freezes access until the installed session is reconciled once", async t => {
  let installed;
  let attempts = 0;
  const { owner, open, browse, store, driver, id } = await fixture(t, {
    async restore(m, data, operation) {
      attempts++;
      installed = operation;
      throw new Error("lost reply");
    },
    async outcome() { throw new Error("disconnected"); },
  });
  await owner.call("previewCreate", { port: 3000 });
  const [link] = await owner.call("previewList");
  const cookie = await open(owner, link);
  const restore = { expectedSession: "first", checkpoint };
  await owner.call("handoffRestore", restore, 409);
  assert.equal((await store.one("SELECT operation FROM pending_handoffs WHERE machine=?", id)).operation, installed);
  await owner.call("share", { audience: "workspace", users: [] }, 409);
  await owner.call("send", { prompt: "Not yet" }, 409);
  await owner.call("machineInspect", { op: "input" }, 409);
  await owner.call("handoffRestore", restore, 409);
  assert.equal((await browse(link.url, cookie)).status, 409);
  await owner.call("read", {}, 409);
  driver.outcome = async (m, operation) => operation === installed;
  assert.equal((await owner.call("read")).messages[0].text, installed);
  assert.equal((await owner.call("read")).messages[0].text, installed);
  assert.equal(attempts, 1);
  assert.deepEqual(await owner.call("previewList"), []);
  assert.deepEqual((await owner.call("handoffHistory")).sessions.map(row => row.session), ["first"]);
});

test("a confirmed uninstalled handoff unlocks the original task without retrying", async t => {
  const { owner } = await fixture(t, {
    async restore() { throw new Error("disconnected"); },
    async outcome() { return false; },
  });
  await owner.call("handoffRestore", { expectedSession: "first", checkpoint }, 409);
  assert.equal((await owner.call("read")).messages[0].text, "first");
  await owner.call("share", { audience: "workspace", users: [] });
});

test("terminal reads alone never extend a paid lease and pi cannot accept manual handoffs", async t => {
  const { owner, store, id } = await fixture(t);
  const earlier = now() - 40;
  await store.run("UPDATE machine_leases SET activity=? WHERE machine=?", earlier, id);
  await owner.call("machineInspect", { op: "read" });
  assert.equal((await store.one("SELECT activity FROM machine_leases WHERE machine=?", id)).activity, earlier);
  await store.run("UPDATE machines SET harness='pi' WHERE id=?", id);
  await owner.call("handoffCapture", {}, 409);
  await owner.call("handoffRestore", { expectedSession: "first", checkpoint: { ...checkpoint, harness: "pi" } }, 409);
});

test("a preview request during a slow idle check keeps the machine awake", async t => {
  const { owner, open, browse, store, fleet, driver, id } = await fixture(t);
  await owner.call("previewCreate", { port: 3000 });
  const [link] = await owner.call("previewList");
  const cookie = await open(owner, link);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  driver.pulse = async () => {
    entered.resolve();
    await release.promise;
    return {};
  };
  await store.run("UPDATE machine_leases SET activity=?,heartbeat=? WHERE machine=?", now() - 150, now() - 20, id);
  const checking = fleet.sweep(false, true);
  await entered.promise;
  try {
    assert.equal((await browse(link.url, cookie)).status, 200);
  } finally {
    release.resolve();
    await checking;
  }
  assert.equal((await store.one("SELECT state FROM machines WHERE id=?", id)).state, "running");
});

test("public preview never exposes managed machine tools", async t => {
  const { owner, calls } = await fixture(t, { disabled: true });
  const overview = await owner.call("overview");
  for (const key of ["inspection", "handoff", "portPreviews"]) assert.equal(overview[key], false);
  await owner.call("previewCreate", { port: 3000 }, 403);
  await owner.call("machineInspect", { op: "open" }, 503);
  await owner.call("handoffCapture", {}, 503);
  assert.deepEqual(calls, []);
});

test("warm wake restarts only missing published startup ports, not unrelated commands or healthy apps", async t => {
  const scripts = [];
  const ports = [];
  let probe;
  const m = { id: "machine", kind: "task", project: "project", provider: "bx_test", session: "current", gatewayToken: secret(),
    config: { restartPorts: [3000, 4173], repositories: [{ repo: "studio/web", startup: [
      { command: "setup once", timeout: 60 }, { command: "healthy", port: 3000, timeout: 60 },
      { command: "restart", port: 4173, timeout: 60 }, { command: "other", port: 4300, timeout: 60 },
    ] }] } };
  async function boat(...args) {
    if (args[0] === "files") return scripts.push(await readFile(args[3], "utf8"));
    if (args.includes(probeServer)) return JSON.stringify({ stdout: "warm" });
    if (args.includes(checkGateway)) {
      const response = await fetch(probe + "/health", { headers: { authorization: "Bearer " + m.gatewayToken } });
      assert.equal(response.status, 200);
      return JSON.stringify({ stdout: "a".repeat(64) + " " + await response.text() });
    }
    if (args.includes("--detach")) {
      ports.push(args.at(-2));
      return JSON.stringify({ processId: 10 });
    }
    if (args.includes("--status")) return JSON.stringify({ running: true });
    if (args.includes("sh") && args.includes("--json")) return JSON.stringify({ stdout: "ready" });
    if (args.includes("python3")) {
      assert.deepEqual(args.slice(-2), ["3000", "4173"]);
      return JSON.stringify({ stdout: "[4173]" });
    }
  }
  const driver = boatDriver(undefined, boat, (vm, remote, local, reverse) => {
    if (reverse) probe = `http://127.0.0.1:${local}`;
    return { exitCode: null, kill() { this.exitCode = 0; } };
  }, { rpc: async () => {} });
  t.after(() => driver.close());
  assert.equal(await driver.start(m, null, now() + 180, () => "fixture"), m.session);
  assert.deepEqual(scripts, ["restart"]);
  assert.deepEqual(ports, ["4173"]);
});
