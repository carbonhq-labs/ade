import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import pg from "pg";
import { service } from "./service.mjs";
import { now, secret } from "./store.mjs";
import { local } from "./local.mjs";
import { Refusal } from "./plans.mjs";

const scopes = ["tasks:create", "tasks:reply", "tasks:events", "usage:read"];
const create = "api/v1/tasks";
const usage = "api/v1/usage";
const reply = id => `${create}/${id}/replies`;
const stream = id => `${create}/${id}/events`;
const message = () => ({ requestId: randomUUID(), prompt: "Private integration prompt" });

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "carbon-api-"));
  let app, workspace, databaseUrl, drop;
  t.after(async () => {
    try { await app?.close(); }
    finally { await drop?.(); await rm(dir, { recursive: true, force: true }); }
  });
  const host = process.env.CARBON_TEST_PG_SOCKET;
  if (host) {
    assert(host.startsWith("/"));
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const db = "api_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + db);
    databaseUrl = "postgres:///" + db + "?host=" + encodeURIComponent(host);
    drop = async () => {
      try { await admin.query("DROP DATABASE " + db); }
      finally { await admin.end(); }
    };
  }
  const f = { starts: [], stops: [], sent: [], store: () => app.store, tick: () => app.activity.tick(),
    record: (machine, kind) => app.activity.record(machine, kind),
    async sweep() {
      await app.store.run("UPDATE machine_leases SET heartbeat=0");
      await app.fleet.sweep();
    } };
  const driver = options.driver ?? {
    requiresModel: !options.preview, disabled: !!options.preview, setup: true,
    async start(m, repo, deadline, key, save, github) {
      f.starts.push(m.id);
      f.model = key;
      f.github = github;
      if (f.noCapacity) throw new Refusal(503, "No capacity");
      await save("bx_" + randomUUID());
      await f.starting?.();
      const id = m.session ?? randomUUID();
      if (!m.session) {
        await m.beforeInitialSend?.(id);
        f.sent.push({ id: m.id, prompt: m.prompt });
      }
      return id;
    },
    async chat(m, prompt, task, delivery) {
      if (prompt) {
        await f.beforeReply?.();
        await m.beforeReply?.();
        f.sent.push({ id: m.id, prompt, delivery });
        if (f.dropReply) throw new Error("sensitive provider text");
      }
      return { messages: [{ role: "assistant", text: "private response" }], queuedId: delivery === "queue" ? randomUUID() : null };
    },
    async pulse() { return { working: !!f.working, queued: f.queued ?? [] }; },
    async stop(m) { f.stops.push(m.id); },
  };
  const config = { driver, file: join(dir, "db.sqlite"), databaseUrl, origins: ["tauri://localhost"],
    url: "http://127.0.0.1:4719", authSecret: secret(), polar: {}, previewCode: options.preview ? secret() : undefined };
  async function restart() {
    await app?.close();
    app = await service(config);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
  }
  await restart();
  const endpoint = path => `http://127.0.0.1:${app.server.address().port}/${path}`;
  function fetchAs(token, path, data, headers) {
    return fetch(endpoint(path), { method: data ? "POST" : "GET", body: data && JSON.stringify(data),
      headers: { ...(token && { authorization: "Bearer " + token }), ...(data && { "content-type": "application/json" }), ...headers },
      signal: AbortSignal.timeout(15000) });
  }
  async function api(token, path, data, status = 200) {
    const res = await fetchAs(token, path, data);
    assert.equal(res.status, status, `${path}: ${res.status}`);
    return res.json();
  }
  async function signup(name) {
    let token;
    async function call(action, data = {}, status = 200) {
      const res = await fetchAs(token, action, { workspace, ...data }, { origin: "tauri://localhost",
        ...(config.previewCode && { "x-carbon-preview": config.previewCode }) });
      assert.equal(res.status, status, `${action}: ${res.status}`);
      token ??= res.headers.get("set-auth-token");
      return res.json();
    }
    const { user } = await call("api/auth/sign-up/email", { name, email: name + "@example.test", password: secret() });
    return Object.assign(call, { id: user.id, token });
  }
  const owner = await signup("owner"), member = await signup("member");
  workspace = (await owner("workspace", { name: "Workspace" })).id;
  await app.store.run("UPDATE workspaces SET plan='plus',period=?,expires=?", now(), now() + 86400);
  await member("join", await owner("invite"));
  const { id: project } = await owner("project", { name: "App", audience: "workspace" });
  const connect = who => who("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
  if (!options.preview) {
    await connect(owner);
    await connect(member);
  }
  async function keyInput(who, selected) {
    const { versions } = await who("overview");
    const input = { days: 7, name: "Release helper", scopes: selected };
    if (selected.some(s => s !== "usage:read")) input.project = project;
    if (selected.includes("tasks:create")) input.size = "small";
    if (selected.includes("tasks:create") || selected.includes("tasks:reply")) {
      Object.assign(input, { harness: "claude_code", modelProvider: "anthropic", dailyLimit: 5,
        consent: { model: versions.anthropic, github: versions.github ?? null, weight: input.size ? 1 : null, setup: 0, copy: null, branch: "" } });
    }
    return input;
  }
  const mint = async (who = owner, selected = scopes, extra = {}) =>
    who("apiKeyCreate", { ...await keyInput(who, selected), ...extra });
  const launch = async (creator, changes = {}) => (await creator("create", {
    project, name: "Private task", kind: "task", size: "small", audience: "workspace", ...changes,
  })).id;
  return Object.assign(f, { owner, member, project, workspace, mint, keyInput, api, fetchAs, launch, connect, restart });
}

test("only an interactive session can mint, list or revoke its own expiring, digest-only credentials", async t => {
  const { owner, member, mint, api, store, workspace } = await fixture(t);
  const { key, token } = await mint();
  assert(token.startsWith("sk-carbon-") && token.length === 53);
  assert.equal(key.expires - key.created, 7 * 86400);
  assert.equal(key.lastUsed, null);
  assert.deepEqual((await owner("apiKeyList")).keys, [key]);
  assert.deepEqual((await member("apiKeyList")).keys, []);
  assert(!JSON.stringify(await store().all("SELECT * FROM api_keys")).includes(token));
  assert(!JSON.stringify(await owner("overview")).includes(token));
  await member("apiKeyRevoke", { id: key.id }, 404);
  for (const path of ["apiKeyCreate","apiKeyList","apiKeyRevoke","overview","send","create","deliveryMerge","control"]) {
    await api(token, path, { workspace }, 401);
  }
  for (const invalid of [null, owner.token, secret()]) await api(invalid, usage, null, 401);
  await api(token, usage);
  assert((await owner("apiKeyList")).keys[0].lastUsed >= key.created);
  await store().run("UPDATE api_keys SET expires=?", now());
  const expired = await api(token, usage, null, 401);
  await owner("apiKeyRevoke", { id: key.id });
  assert.deepEqual(await api(token, usage, null, 401), expired);
  assert.deepEqual((await owner("apiKeyList")).keys, []);
  assert(!JSON.stringify(await owner("activity")).includes(token));
});

test("scopes are independent, bind one project and never expose another member's machine usage", async t => {
  const { api, mint, owner, member, launch, workspace, project, fetchAs, store } = await fixture(t);
  const id = await launch(member);
  const balance = (await mint(owner, ["usage:read"])).token;
  const events = (await mint(owner, ["tasks:events"])).token;
  const send = (await mint(owner, ["tasks:reply"])).token;
  const start = (await mint(owner, ["tasks:create"])).token;
  for (const token of [send, balance, events]) await api(token, create, message(), 403);
  for (const token of [send, start, events]) await api(token, usage, null, 403);
  for (const token of [send, start, balance]) await api(token, stream(id), null, 403);
  for (const token of [balance, start, events, send]) await api(token, reply(id), message(), 403);
  const report = await api(balance, usage);
  assert.equal(report.workspace, workspace);
  assert.equal(report.unit, "weighted_seconds");
  assert.equal(report.limit, 10000 * 60);
  assert(report.reserved > 0 && report.used <= report.reserved);
  assert.equal(report.available, report.limit - report.reserved);
  assert(!JSON.stringify(report).includes(member.id));
  await api(balance, usage + "?workspace=" + workspace, null, 400);
  const { id: other } = await owner("project", { name: "Other" });
  const elsewhere = await launch(owner, { project: other });
  await api(events, stream(elsewhere), null, 403);
  await api(send, reply(elsewhere), message(), 403);
  const { id: second } = await owner("workspace", { name: "Other" });
  await owner("apiKeyCreate", { workspace: second, project, name: "Wrong workspace", days: 1, scopes: ["tasks:events"] }, 402);
  await store().run("UPDATE workspaces SET plan='plus',period=?,expires=? WHERE id=?", now(), now() + 86400, second);
  await owner("apiKeyCreate", { workspace: second, project, name: "Wrong workspace", days: 1, scopes: ["tasks:events"] }, 403);
  const { id: foreign } = await owner("project", { workspace: second, name: "Outside" });
  const foreignId = await launch(owner, { workspace: second, project: foreign });
  await api(events, stream(foreignId), null, 403);
  await api(send, reply(foreignId), message(), 403);
  await api(start, create, { ...message(), workspace: second }, 400);
  const res = await fetchAs(events, stream(id));
  assert.equal(res.status, 200);
  await res.body.cancel();
});

async function* updates(response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /^text\/event-stream/);
  let buffer = "";
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const frames = (buffer + chunk).split("\n\n");
    buffer = frames.pop();
    for (const frame of frames) {
      if (frame.startsWith(":")) continue;
      const line = frame.split("\n").find(s => s.startsWith("data:"));
      if (line) yield JSON.parse(line.slice(5));
    }
  }
}

test("a local headless task runs, streams, takes a reply and resumes by ID without sender text or duplicate charges", async t => {
  const f = await fixture(t, { driver: await local() });
  const { token } = await f.mint();
  const { taskId } = await f.api(token, create, message(), 201);
  const history = updates(await f.fetchAs(token, stream(taskId)));
  const first = (await history.next()).value;
  assert.equal(first.kind, "started");
  await history.return();
  async function finish(unread) {
    for (let i = 0; i < 60; i++) {
      await f.tick();
      if ((await f.owner("taskFeed")).unread === unread) return;
      await wait(50);
    }
    assert.fail("Missing headless result");
  }
  await finish(1);
  const live = updates(await f.fetchAs(token, stream(taskId), null, { "Last-Event-ID": String(first.id) }));
  const done = (await live.next()).value;
  assert.equal(done.kind, "completed");
  assert(done.id > first.id);
  const body = message();
  await f.api(token, reply(taskId), body, 202);
  await f.api(token, reply(taskId), body);
  await finish(2);
  const sent = (await live.next()).value;
  const result = (await live.next()).value;
  assert.deepEqual([sent.kind, result.kind], ["message", "completed"]);
  assert(sent.id > done.id && result.id > sent.id);
  for (const row of [first, done, sent, result]) {
    assert.deepEqual(Object.keys(row).sort(), ["actor","alert","created","id","kind","label","machine"]);
    assert.equal(row.machine, taskId);
    assert(!JSON.stringify(row).includes(body.prompt));
  }
  await live.return();
  await f.owner("stop", { id: taskId });
  const stopped = updates(await f.fetchAs(token, stream(taskId), null, { "Last-Event-ID": String(result.id) }));
  assert.equal((await stopped.next()).value.kind, "stopped");
  await stopped.return();
  assert.equal((await f.owner("taskFeed")).unread, 2);
  assert.equal((await f.owner("usage")).length, 1);
});

test("open streams stop on loss of the key, task, project, plan or workspace membership", async t => {
  const f = await fixture(t);
  const { owner, member, project } = f;
  const id = await f.launch(owner, { kind: "atom" });
  await f.record(id, "permission");
  const { token, key } = await f.mint(member, ["tasks:events"]);
  const start = updates(await f.fetchAs(token, stream(id)));
  const first = (await start.next()).value;
  assert.equal(first.kind, "started");
  await member("apiKeyRevoke", { id: key.id });
  await f.record(id, "failed");
  assert.equal((await start.next()).done, true);
  await f.api(token, stream(id), null, 401);
  const reader = (await f.mint(member, ["tasks:events"])).token;
  for (const resource of [id, project]) {
    const quiet = await f.fetchAs(reader, stream(id), null, { "Last-Event-ID": "2147483647" });
    assert.equal(quiet.status, 200);
    await owner("share", { id: resource, audience: "private", users: [] });
    assert.equal(await quiet.text(), "");
    await f.api(reader, stream(id), null, resource === id ? 403 : 401);
    await owner("share", { id: resource, audience: "workspace", users: [] });
  }
  const another = (await f.mint(member, ["tasks:events"])).token;
  for (const change of ["plan","membership"]) {
    const res = await f.fetchAs(another, stream(id), null, { "Last-Event-ID": "2147483647" });
    assert.equal(res.status, 200);
    if (change === "plan") await f.store().run("UPDATE workspaces SET expires=?", now() - 1);
    else await owner("remove", { member: member.id });
    assert.equal(await res.text(), "");
    await f.api(another, stream(id), null, change === "plan" ? 402 : 401);
    await f.store().run("UPDATE workspaces SET expires=?", now() + 86400);
  }
});

test("revoking a reply key during guest lookup prevents dispatch", async t => {
  const f = await fixture(t);
  const { token, key } = await f.mint(f.owner, ["tasks:reply"]);
  const id = await f.launch(f.owner);
  f.beforeReply = () => f.owner("apiKeyRevoke", { id: key.id });
  await f.api(token, reply(id), message(), 401);
  assert.equal(f.sent.length, 1);
});

test("an API task cannot borrow a replacement model or GitHub connection until idle", async t => {
  const f = await fixture(t);
  const github = () => f.owner("connect", { provider: "github", key: secret() });
  await github();
  const { token } = await f.mint();
  const { taskId } = await f.api(token, create, message(), 201);
  assert(await f.model());
  assert(await f.github());
  f.working = true;
  await f.connect(f.owner);
  await github();
  await f.sweep();
  assert.equal(await f.model(), null);
  assert.equal(await f.github(), null);
  await f.api(token, reply(taskId), message(), 409);
  f.working = false;
  await f.sweep();
  assert(await f.model());
  assert(await f.github());
});

test("a queued or unconfirmed API reply pins the account through restart and revocation", async t => {
  const f = await fixture(t);
  const id = await f.launch(f.owner, { kind: "atom" });
  const { token, key } = await f.mint(f.owner, ["tasks:reply"]);
  f.dropReply = true;
  await f.api(token, reply(id), { ...message(), delivery: "queue" }, 502);
  await f.owner("apiKeyRevoke", { id: key.id });
  await f.connect(f.owner);
  await f.restart();
  await f.owner("resume", { id });
  f.queued = [{ id: "outstanding" }];
  await f.sweep();
  assert.equal(await f.model(), null);
  f.queued = [];
  await f.sweep();
  assert(await f.model());
});

test("a confirmed preallocation failure returns the daily slot and leaves no billed time", async t => {
  const f = await fixture(t);
  const { token } = await f.mint(f.owner, scopes, { dailyLimit: 1 });
  f.noCapacity = true;
  const body = message();
  await f.api(token, create, body, 503);
  assert.equal((await f.api(token, usage)).reserved, 0);
  assert.equal((await f.store().all("SELECT * FROM api_writes")).length, 0);
  f.noCapacity = false;
  await f.api(token, create, body, 201);
  await f.api(token, create, body, 200);
  assert.equal(f.sent.length, 1);
});

test("reply-only keys can address a running repository task without cloning", async t => {
  const f = await fixture(t);
  const { id: project } = await f.owner("project", { repo: "example/app" });
  const id = await f.launch(f.owner, { project });
  const { token } = await f.mint(f.owner, ["tasks:reply"], { project });
  await f.api(token, reply(id), message(), 202);
  assert.equal(f.starts.length, 1);
});

test("retries, concurrent duplicates and key rotation do not double-send or spend twice", async t => {
  const f = await fixture(t);
  const { owner, api, mint, store, project } = f;
  const { key, token } = await mint();
  const initial = message();
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  f.starting = () => { entered.resolve(); return release.promise; };
  const attempt = api(token, create, initial, 201);
  await entered.promise;
  try { await api(token, create, initial, 409); }
  finally { release.resolve(); }
  const first = await attempt;
  const id = first.taskId;
  assert.deepEqual(first, { taskId: id, requestId: initial.requestId, deduped: false });
  assert.deepEqual(await api(token, create, initial), { ...first, deduped: true });
  await api(token, create, { ...initial, prompt: "changed" }, 409);
  const m = await store().one("SELECT * FROM machines WHERE id=?", id);
  assert.deepEqual([m.creator, m.project, m.audience, m.weight], [owner.id, project, "private", 1]);
  const body = { ...message(), delivery: "queue" };
  const sent = await api(token, reply(id), body, 202);
  assert.deepEqual(sent, { taskId: id, requestId: body.requestId, deduped: false });
  assert.equal(f.sent.at(-1).delivery, "queue");
  assert(!JSON.stringify(sent).includes("private response"));
  await api(token, reply(id), { ...body, delivery: "steer" }, 409);
  await owner("apiKeyRevoke", { id: key.id });
  const rotated = (await mint()).token;
  await f.restart();
  assert.equal((await api(rotated, create, initial)).deduped, true);
  assert.equal((await api(rotated, reply(id), body)).deduped, true);
  assert.equal(f.starts.length, 1);
  assert.equal(f.sent.length, 2);
  assert.equal((await store().all("SELECT * FROM usage")).length, 1);
  const receipts = await store().all("SELECT * FROM api_writes");
  assert.equal(receipts.length, 2);
  for (const sensitive of [token, rotated, initial.prompt]) assert(!JSON.stringify(receipts).includes(sensitive));
});

test("a lost send acknowledgement consumes the request once, including across restarts", async t => {
  const f = await fixture(t);
  const { token } = await f.mint();
  const id = await f.launch(f.owner, { kind: "atom" });
  const input = message();
  f.dropReply = true;
  const error = await f.api(token, reply(id), input, 502);
  assert(!JSON.stringify(error).includes("sensitive"));
  await f.api(token, reply(id), input, 409);
  await f.restart();
  await f.api(token, reply(id), input, 409);
  assert.equal(f.sent.length, 2);
  assert.equal(f.starts.length, 1);
});

test("daily admission is atomic, normal quotas still apply and stopped tasks never wake", async t => {
  const f = await fixture(t);
  const { api, mint, owner, store } = f;
  const { token } = await mint(owner, scopes, { dailyLimit: 1 });
  const attempts = await Promise.all([message(), message()].map(data => f.fetchAs(token, create, data)));
  assert.deepEqual(attempts.map(a => a.status).sort(), [201, 429]);
  const id = f.starts[0];
  await api(token, reply(id), message(), 429);
  assert.equal(f.starts.length, 1);
  assert.equal((await store().all("SELECT * FROM usage")).length, 1);
  await owner("stop", { id });
  await api(token, reply(id), message(), 409);
  assert.equal(f.starts.length, 1);
  await store().run("UPDATE api_writes SET created=?", now() - 86400);
  await store().run("UPDATE workspaces SET expires=?", now() + 20);
  await api(token, create, message(), 402);
  await store().run("UPDATE workspaces SET expires=?", now() + 4000);
  await api(token, create, message(), 201);
  assert.equal(f.starts.length, 2);
  await store().run("UPDATE workspaces SET expires=?", now() - 1);
  await api(token, usage, null, 402);
  await api(token, create, message(), 402);
  await owner("apiKeyRevoke", { id: (await owner("apiKeyList")).keys[0].id });
});

test("rejects unapproved configuration, stale consent, credentials and privileged request fields", async t => {
  const f = await fixture(t);
  const { owner, member, api, mint, project } = f;
  const input = await f.keyInput(owner, scopes);
  for (const changes of [{ days: 0 }, { scopes: [] }, { scopes: ["admin"] }, { scopes: ["tasks:events","tasks:events"] },
    { dailyLimit: 101 }, { dailyLimit: 0 }, { project: "" }, { harness: "__proto__" }]) {
    await owner("apiKeyCreate", { ...input, ...changes }, 400);
  }
  for (const size of ["xlarge", "xxlarge", "nonexistent"]) await owner("apiKeyCreate", { ...input, size }, 403);
  await owner("apiKeyCreate", { ...input, consent: { ...input.consent, weight: 2 } }, 409);
  const { token } = await mint();
  for (const fields of [{ task: "child" }, { workspace: f.workspace }, { permissionMode: "bypassPermissions" },
    { size: "large" }, { project }, { user: member.id }, { audience: "workspace" }, { prompt: token },
    { requestId: "bad" }, { delivery: "queue" }]) await api(token, create, { ...message(), ...fields }, 400);
  await f.connect(owner);
  await api(token, create, message(), 409);
  const next = (await mint()).token;
  await owner("projectSettings", { id: project, branch: "main" });
  await api(next, create, message(), 409);
  assert.equal(f.starts.length, 0);
});

test("revocation between reservation and first send cancels provisioning and releases the reservation", async t => {
  const f = await fixture(t);
  const { key, token } = await f.mint();
  f.starting = () => f.owner("apiKeyRevoke", { id: key.id });
  await f.api(token, create, message(), 401);
  assert.deepEqual(f.stops, f.starts);
  assert.equal(f.sent.length, 0);
  const [row] = await f.store().all('SELECT "end" AS until FROM usage');
  assert(row.until <= now());
  await f.api(token, create, message(), 401);
});

test("project loss and member removal permanently invalidate affected keys", async t => {
  const f = await fixture(t);
  const { owner, member, project, mint, api } = f;
  const { token } = await mint(member);
  const balance = (await mint(member, ["usage:read"])).token;
  await owner("share", { id: project, audience: "private", users: [] });
  await api(token, create, message(), 401);
  await api(balance, usage);
  await owner("share", { id: project, audience: "workspace", users: [] });
  await api(token, create, message(), 401);
  await owner("remove", { member: member.id });
  await member("join", await owner("invite"));
  await api(balance, usage, null, 401);
  assert.deepEqual((await member("apiKeyList")).keys, []);
});

test("the hosted preview cannot grant or use API access", async t => {
  const { owner, api } = await fixture(t, { preview: true });
  assert.equal((await owner("overview")).apiAccess, false);
  for (const action of ["apiKeyCreate","apiKeyList","apiKeyRevoke"]) await owner(action, {}, 403);
  await api(null, create, message(), 403);
  await api(null, usage, null, 403);
});
