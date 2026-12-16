import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import test from "node:test";
import { boatDriver } from "./boat.mjs";
import { database } from "./database.mjs";
import { toolsSchema } from "./machineTools.mjs";
import { now, requireThat } from "./plans.mjs";
import { portRelay } from "./portRelay.mjs";
import { checkPreviewDomain, hostedPreviews, previewGrantSchema } from "./splitPreviews.mjs";

const config = { delivery: true, url: "https://hosted.example.test", previewDomain: "apps.preview.test" };
const host = "127.0.0.1";

async function fixture(t) {
  const store = database(":memory:");
  await store.exec(`
    CREATE TABLE machines(id TEXT PRIMARY KEY);
    INSERT INTO machines VALUES('task');
    CREATE TABLE session(id TEXT PRIMARY KEY, "userId" TEXT, "expiresAt" INTEGER);
    CREATE TABLE hosted_handoffs(machine TEXT PRIMARY KEY REFERENCES machines ON DELETE CASCADE,
      grant_id TEXT UNIQUE NOT NULL, recipient TEXT NOT NULL);
    ${toolsSchema}
    ${previewGrantSchema}`);
  const expiresAt = Date.now() + 3600000;
  for (const uid of ["owner","guest"]) await store.run("INSERT INTO session VALUES(?,?,?)", uid, uid, expiresAt);
  const m = { id: "task", kind: "task", creator: "owner", workspace: "w", audience: "private",
    state: "running", project: "p", provider: "bx_fixture", deadline: now() + 900 };
  const state = { held: true, paid: true, project: true, verified: true, requests: [], touches: 0 };
  async function access(workspace, uid, id, ownerOnly) {
    requireThat(state.paid, "Plan required.", 402);
    requireThat(workspace === m.workspace && id === m.id && state.project && state.verified, "Access denied.", 403);
    if (uid === m.creator) return m;
    const row = await store.one("SELECT grant_id FROM hosted_handoffs WHERE machine=? AND recipient=?", id, uid);
    requireThat(!ownerOnly && row, "Not shared.", 403);
    return { ...m, handoffGrant: row.grant_id };
  }
  const driver = boatDriver(assert.fail, assert.fail, async (vm, remote, local, reverse) => {
    assert.deepEqual([vm, remote, reverse], [m.provider, 3000, undefined]);
    const app = createServer(async (req, res) => {
      state.requests.push(req.headers);
      res.setHeader("Set-Cookie", "app=ignored");
      res.write("private");
      await state.delay?.();
      res.end(" app");
    }).listen(local, host);
    await once(app, "listening");
    return { exitCode: null, kill() { app.close(); app.closeAllConnections(); } };
  });
  const { server, dispatch } = hostedPreviews({ config, store, driver, access,
    guard: async () => requireThat(state.held, "Worker lease lost.", 503),
    environment: { invalid: async () => state.invalid },
    fleet: { async requireSettled() {}, async touch() { state.touches++; } },
  });
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    driver.close();
    await store.close();
  });
  server.listen(0, host);
  await once(server, "listening");
  const command = (uid, action, data = {}, session = uid) => dispatch("preview" + action, { id: "w" },
    { id: uid }, { id: m.id, ...data }, { id: session, expiresAt });
  const owner = (...args) => command("owner", ...args);
  const guest = (...args) => command("guest", ...args);
  await owner("Create", { port: 3000 });
  const [link] = await owner("List");
  const preview = link.id;
  const { origin, hostname } = new URL(link.url);
  const ticket = async who => new URL((await who("Open", { preview })).url).hash.slice(1);
  function browse({ code, cookie, headers } = {}) {
    return new Promise((resolve, reject) => {
      const req = request({ host, port: server.address().port, method: code ? "POST" : "GET",
        path: code ? "/_carbon/redeem" : "/", agent: false,
        headers: { host: hostname, origin, cookie: cookie ?? "", authorization: "ignored", ...headers },
      }, async res => {
        let text = "";
        for await (const chunk of res) text += chunk;
        resolve({ status: res.statusCode, text, cookie: res.headers["set-cookie"]?.[0] });
      });
      req.on("error", reject);
      req.end(code);
    });
  }
  async function open(who) {
    const code = await ticket(who);
    const { status, cookie } = await browse({ code });
    assert.equal(status, 204);
    assert.match(cookie, /^__Host-carbon=[\w-]{43}; Path=\/; Max-Age=1800; Secure; HttpOnly; SameSite=Strict$/);
    assert.equal((await browse({ code })).status, 401);
    return cookie.split(";")[0];
  }
  const handoff = (grant, recipient = "guest") => store.run("INSERT INTO hosted_handoffs VALUES('task',?,?)", grant, recipient);
  const share = (shared, grant) => owner("Share", { preview, shared, grant });
  return { store, owner, guest, preview, link, ticket, browse, open, state, m, handoff, share };
}

test("hosted previews require opt-in and a dedicated HTTPS site", () => {
  assert.throws(() => hostedPreviews({ config: { ...config, delivery: false } }), { status: 503 });
  assert.throws(() => checkPreviewDomain({ ...config, url: "http://hosted.example.test" }), { status: 503 });
  for (const previewDomain of [undefined, "example.test", "apps.example.test", "*.preview.test",
    "https://preview.test", "apps-.preview.test", "preview.test:1234", "127.0.0.1"]) {
    assert.throws(() => checkPreviewDomain({ ...config, previewDomain }), { status: 503 });
  }
});

test("only the approved application port crosses the guarded private tunnel", async t => {
  const { owner, state, preview, link, browse, open, store } = await fixture(t);
  for (const port of [22, 1023, 7317, 7412, 65536, 1024.5, "3000"]) await assert.rejects(owner("Create", { port }), { status: 400 });
  assert.deepEqual(link, { id: preview, port: 3000, shared: false, url: `https://${preview}.apps.preview.test` });
  assert.equal((await browse()).status, 401);
  await assert.rejects(owner("Open", { preview }, "guest"), { status: 401 });
  const cookie = await open(owner);
  assert.equal((await browse({ cookie, headers: { host: "hosted.example.test" } })).status, 404);
  assert.equal((await browse({ cookie, headers: { origin: config.url } })).status, 403);
  assert.deepEqual(await browse({ cookie }), { status: 200, text: "private app", cookie: undefined });
  assert.equal(state.requests[0].cookie, undefined);
  assert.equal(state.requests[0].authorization, undefined);
  assert.equal(state.touches, 1);
  await store.run("UPDATE port_previews SET port=7317");
  assert.equal((await browse({ cookie })).status, 400);
  assert.equal(state.requests.length, 1);
  await owner("Revoke", { preview });
  assert.equal((await browse({ cookie })).status, 401);
});

test("sharing requires the exact grant shown to the owner, even when the recipient changes before submission", async t => {
  const { owner, guest, handoff, share, open, browse, store } = await fixture(t);
  await handoff("first", "alice");
  await store.run("DELETE FROM hosted_handoffs");
  await handoff("second");
  await assert.rejects(share(true), { status: 409 });
  await assert.rejects(share(true, "first"), { status: 409 });
  assert.equal((await owner("List"))[0].shared, false);
  assert.deepEqual(await guest("List"), []);
  await share(true, "second");
  const cookie = await open(guest);
  await assert.rejects(share(true, "first"), { status: 409 });
  assert.equal((await browse({ cookie })).status, 200);
  await share(false);
  assert.deepEqual(await guest("List"), []);
});

test("a new handoff needs a new share, ticket and browser cookie, including after regrant to the same person", async t => {
  const { owner, guest, handoff, share, preview, open, ticket, browse, store } = await fixture(t);
  await assert.rejects(share(true), { status: 409 });
  await handoff("first");
  assert.deepEqual(await guest("List"), []);
  await assert.rejects(guest("Open", { preview }), { status: 403 });
  await assert.rejects(guest("Share", { preview, shared: true }), { status: 403 });
  await share(true, "first");
  assert.deepEqual(await guest("List"), await owner("List"));
  const cookie = await open(guest);
  const code = await ticket(guest);
  assert.equal((await browse({ cookie })).status, 200);
  const { revision } = await store.one("SELECT revision FROM hosted_preview_grants WHERE preview=?", preview);
  await store.run("DELETE FROM hosted_handoffs");
  await handoff("next");
  assert.equal((await owner("List"))[0].shared, false);
  assert.deepEqual(await guest("List"), []);
  assert.equal((await browse({ cookie })).status, 403);
  await store.run("INSERT INTO hosted_preview_grants VALUES(?,'next',?)", preview, revision);
  assert.equal((await browse({ code })).status, 403);
  assert.equal((await browse({ cookie })).status, 403);
  const next = await open(guest);
  await share(false);
  await share(true, "next");
  assert.equal((await browse({ cookie: next })).status, 401);
  const active = await open(guest);
  await store.run(`UPDATE session SET "expiresAt"=0 WHERE id='guest'`);
  assert.equal((await browse({ cookie: active })).status, 401);
});

test("billing, access, worker and machine checks also fence a buffered response", async t => {
  const { state, m, owner, guest, handoff, share, open, ticket, browse, store } = await fixture(t);
  await handoff("grant");
  await share(true, "grant");
  const cookie = await open(guest);
  for (const [flag, status] of [["paid",402], ["verified",403], ["project",403], ["held",503]]) {
    const code = await ticket(guest);
    state[flag] = false;
    await assert.rejects(owner("List"), { status });
    assert.equal((await browse({ code })).status, status);
    assert.equal((await browse({ cookie })).status, status);
    state[flag] = true;
  }
  state.invalid = true;
  assert.equal((await browse({ cookie })).status, 409);
  state.invalid = false;
  m.deadline = now();
  assert.equal((await browse({ cookie })).status, 409);
  m.deadline += 900;
  assert.deepEqual(state.requests, []);
  state.delay = () => store.run("DELETE FROM hosted_handoffs");
  const response = await browse({ cookie });
  assert.equal(response.status, 403);
  assert.doesNotMatch(response.text, /private/);
  assert.equal(state.requests.length, 1);
});

test("losing a tunnel during an asynchronous launch retires the late process", async () => {
  const starting = Promise.withResolvers();
  const launch = Promise.withResolvers();
  const killed = Promise.withResolvers();
  const tunnels = portRelay(async () => { starting.resolve(); return launch.promise; }, async () => 3001);
  const operation = tunnels.port({ id: "task", provider: "bx_fixture" }, 3000);
  await starting.promise;
  tunnels.disconnect();
  await assert.rejects(operation, { status: 502 });
  launch.resolve({ exitCode: null, kill: killed.resolve });
  assert.equal(await killed.promise, "SIGKILL");
});
