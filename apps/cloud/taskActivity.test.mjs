import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { service } from "./service.mjs";
import { now, secret } from "./store.mjs";
import { local } from "./local.mjs";
import { setTimeout as wait } from "node:timers/promises";

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), "activity-"));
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
    const db = "activity_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + db);
    databaseUrl = "postgres:///" + db + "?host=" + encodeURIComponent(host);
    drop = async () => {
      try { await admin.query("DROP DATABASE " + db); }
      finally { await admin.end(); }
    };
  }
  const f = { starts: 0, calls: [], signals: [], cursor: null, store: () => app.store, tick: () => app.activity.tick() };
  const driver = options.driver ?? {
    setup: true, disabled: options.preview,
    async start(m, repo, deadline, key, save) {
      f.starts++;
      await save("bx_" + randomUUID());
      const id = m.session ?? randomUUID();
      await m.beforeInitialSend?.(id);
      return id;
    },
    async taskSignals(m, after) {
      f.calls.push({ machine: m.id, after });
      if (f.hold) await f.hold(m);
      if (f.offline) throw new Error("private machine details");
      return { cursor: f.cursor, events: f.signals };
    },
    async chat(m, prompt, task, delivery) { return { messages: [], queuedId: delivery === "queue" ? randomUUID() : null }; },
    async control() { return {}; },
    async pulse() { return {}; },
    async capture() {},
    async restore(m, checkpoint, operation) {
      if (f.lostAck) throw new Error("Lost acknowledgement");
      return operation;
    },
    async outcome() { return true; },
    async stop() {},
    async startJob() { return "process"; },
    async cancelJob() {},
    async jobStatus() { return { running: false, exitCode: 1, output: "private command output" }; },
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
  function client() {
    let token;
    return async (action, data = {}, status = 200) => {
      const response = await fetch(`http://127.0.0.1:${app.server.address().port}/${action}`, {
        method: "POST", body: JSON.stringify({ workspace, ...data }), headers: { origin: "tauri://localhost",
          "content-type": "application/json", ...(token && { authorization: "Bearer " + token }),
          ...(config.previewCode && { "x-carbon-preview": config.previewCode }) },
      });
      const body = await response.json();
      assert.equal(response.status, status, `${action}: ${response.status} ${body.message ?? ""}`);
      token ??= response.headers.get("set-auth-token");
      return body;
    };
  }
  async function signup(name) {
    const call = client();
    const { user } = await call("api/auth/sign-up/email", { name, email: name + "@example.test", password: secret() });
    return Object.assign(call, { id: user.id });
  }
  const owner = await signup("owner"), member = await signup("member");
  workspace = (await owner("workspace", { name: "Workspace" })).id;
  await app.store.run("UPDATE workspaces SET plan='plus',period=?,expires=?", now(), now() + 86400);
  await member("join", await owner("invite"));
  const { id: project } = await owner("project", { name: "App", audience: "workspace" });
  if (driver.requiresModel) await owner("connect", { provider: "anthropic", key: secret() });
  async function launch(kind = "task", creator = owner) {
    return (await creator("create", { kind, project, name: "Private instructions", size: "small", audience: "workspace" })).id;
  }
  async function signal(kind, id = randomUUID()) {
    f.signals = [{ kind, id, created: now() }];
    f.cursor = id;
    await f.tick();
  }
  return Object.assign(f, { owner, member, workspace, project, launch, client, restart, signal,
    fleet: () => app.fleet, overview: async who => (await who("overview")).workspaces.find(w => w.id === workspace) });
}

test("a task timeline and personal inbox survive sleep, duplicate polls, a failed read and restart", async t => {
  const f = await fixture(t);
  const { owner, member } = f;
  const machine = await f.launch();
  const feed = who => who("taskFeed", { machine });
  assert.equal((await feed(owner)).following, true);
  assert.equal((await feed(member)).following, false);
  await owner("send", { id: machine, prompt: "Do not disclose this prompt" });
  await member("send", { id: machine, delivery: "queue", prompt: "Do not disclose this prompt" });
  const first = randomUUID();
  await f.signal("completed", first);
  await Promise.all([f.tick(), f.tick()]);
  const original = await feed(owner);
  assert.deepEqual(original.items.map(x => x.kind), ["completed", "queued", "message", "started"]);
  assert.equal(original.items[1].actor, member.id);
  assert.equal(original.unread, 1);
  assert.equal((await feed(member)).unread, 0);
  assert.equal((await member("taskFeed")).items.length, 0);
  assert.equal((await owner("taskFeed")).items.length, 1);
  for (const text of ["prompt", "Private instructions", first]) assert(!JSON.stringify(original).includes(text));
  assert.equal(f.calls.at(-1).after, first);
  await member("taskFollow", { machine, following: true });
  f.offline = true;
  await f.signal("failed");
  f.offline = false;
  assert.equal((await feed(owner)).unread, 1);
  await f.tick();
  assert.equal(f.calls.at(-1).after, first);
  const before = await f.overview(member);
  assert.equal(before.feed.unread, 1);
  assert.equal(before.feed.latest[0].alert, "failed");
  assert.equal(before.machines[0].unread, 1);
  await owner("stop", { id: machine });
  const count = f.calls.length;
  await f.restart();
  await f.tick();
  assert.equal(f.calls.length, count);
  assert.deepEqual((await f.overview(member)).feed, before.feed);
  assert.equal((await feed(member)).following, true);
  assert.equal(f.starts, 1);
  await owner("resume", { id: machine });
  await f.tick();
  assert.equal(f.calls.at(-1).after, f.cursor);
  assert.equal((await feed(member)).unread, 1);
  await f.signal("completed");
  const ids = before.feed.latest.map(item => item.id);
  await member("taskMarkRead", { ids });
  await member("taskMarkRead", { ids });
  const pending = await member("taskFeed", { unreadOnly: true });
  assert.equal(pending.items.length, 1);
  assert.equal(pending.items[0].kind, "completed");
  assert.equal((await feed(owner)).unread, 3);
  await member("taskFollow", { machine, following: false });
  await f.signal("failed");
  assert.equal((await member("taskFeed")).unread, 1);
  assert.equal((await feed(member)).items[0].unread, false);
  await member("taskMarkRead", { ids: [original.items[0].id] }, 403);
  await member("taskMarkRead", { ids: [] }, 400);
  await member("taskFollow", { machine, following: "false" }, 400);
  await member("activity", {}, 403);
});

test("Atom and project revocation remove subscriptions, receipts and direct links", async t => {
  const f = await fixture(t);
  const { owner, member, project } = f;
  const machine = await f.launch("atom");
  for (const id of [machine, project]) {
    await member("taskFollow", { machine, following: true });
    await f.signal("completed");
    const { latest } = (await f.overview(member)).feed;
    assert.equal(latest.length, 1);
    await owner("share", { id, audience: "private", users: [] });
    assert.equal((await f.overview(member)).feed.unread, 0);
    assert.deepEqual((await member("taskFeed")).items, []);
    await member("taskFeed", { machine }, 403);
    await member("taskFollow", { machine, following: true }, 403);
    await member("taskMarkRead", { ids: [latest[0].id] }, 403);
    await owner("share", { id, audience: "specific", users: [member.id] });
    assert.equal((await member("taskFeed", { machine })).following, false);
    assert.equal((await member("taskFeed")).unread, 0);
  }
  await member("taskFollow", { machine, following: true });
  await f.signal("completed");
  await owner("remove", { member: member.id });
  await member("taskFeed", {}, 403);
  await member("join", await owner("invite"));
  assert.equal((await member("taskFeed")).unread, 0);
  await owner("delete", { id: machine });
  assert.equal((await owner("taskFeed")).unread, 0);
  await owner("taskFeed", { machine }, 403);
  for (const table of ["task_cursors", "task_events", "task_notices", "task_follows"]) {
    assert.equal((await f.store().all(`SELECT * FROM ${table} WHERE machine=?`, machine)).length, 0);
  }
});

test("a task grant does not survive the creator losing access to the underlying project", async t => {
  const f = await fixture(t);
  const { owner, member, project } = f;
  const machine = await f.launch("task", member);
  await owner("taskFollow", { machine, following: true });
  await f.signal("completed");
  assert.equal((await f.overview(owner)).feed.unread, 1);
  await owner("share", { id: project, audience: "private", users: [] });
  const w = await f.overview(owner);
  assert.equal(w.feed.unread, 0);
  assert.equal(w.machines.find(m => m.id === machine)?.unread, undefined);
  await owner("taskFeed", { machine }, 403);
  await owner("share", { id: project, audience: "workspace", users: [] });
  assert.equal((await owner("taskFeed", { machine })).following, false);
  assert.equal((await owner("taskFeed")).unread, 0);
});

test("stopping a fast automation before the first poll captures its outcome without a new reservation", async t => {
  const f = await fixture(t);
  const machine = await f.launch();
  f.cursor = randomUUID();
  f.signals = [{ id: f.cursor, kind: "completed" }];
  await f.fleet().finishTask(f.workspace, f.owner.id, machine);
  await f.tick();
  const w = await f.overview(f.owner);
  assert.equal(w.machines[0].state, "stopped");
  assert.equal(w.feed.unread, 1);
  assert.equal(w.feed.latest[0].kind, "completed");
  assert.equal((await f.store().all("SELECT * FROM usage WHERE machine=?", machine)).length, 1);
  await f.owner("resume", { id: machine });
  await f.tick();
  assert.equal((await f.owner("taskFeed")).unread, 1);
  f.cursor = randomUUID();
  f.signals = [{ id: f.cursor, kind: "failed" }];
  await f.owner("stop", { id: machine });
  assert.deepEqual((await f.owner("taskFeed")).items.map(row => row.kind), ["failed", "completed"]);
});

test("fast turns after confirmed and reconciled handoffs both land in the original task", async t => {
  const f = await fixture(t);
  const id = await f.launch();
  await f.owner("share", { id, audience: "private", users: [] });
  const checkpoint = { head: "a".repeat(40), changes: [], harness: "claude_code",
    history: [{ payload: { type: "user_message", text: "do not replay" } }] };
  for (const lost of [false, true]) {
    f.lostAck = lost;
    const { session: expectedSession } = await f.store().one("SELECT session FROM machines WHERE id=?", id);
    await f.owner("handoffRestore", { id, expectedSession, checkpoint });
    await f.signal("completed");
    assert.equal(f.calls.at(-1).after, null);
    await f.tick();
  }
  assert.equal((await f.owner("taskFeed")).unread, 2);
});

test("personal asks and job outcomes stay owner-only and never carry commands or answers", async t => {
  const f = await fixture(t);
  const { owner, member } = f;
  const machine = await f.launch();
  await member("taskFollow", { machine, following: true });
  await f.signal("permission");
  await f.tick();
  await f.signal("question");
  await owner("control", { id: machine, op: "answer", answers: { reply: "private response" } });
  const data = { id: machine, requestId: randomUUID(), command: "echo private", timeout: 60 };
  await owner("jobStart", data);
  await owner("jobStart", data);
  await f.store().run("UPDATE machine_leases SET heartbeat=0 WHERE machine=?", machine);
  await f.fleet().sweep();
  const timeline = await owner("taskFeed", { machine });
  assert.deepEqual(timeline.items.map(e => e.kind), ["job_failed", "job_running", "answered", "question", "permission", "started"]);
  assert(!JSON.stringify(timeline).includes("private"));
  const notifications = await owner("taskFeed");
  assert.deepEqual(notifications.items.map(e => e.alert), ["failed", "asking", "asking"]);
  assert.deepEqual((await member("taskFeed", { machine })).items.map(e => e.kind), ["answered", "started"]);
  assert.equal((await member("taskFeed")).unread, 0);
});

test("paged inbox reads acknowledge only explicit IDs and never cross workspace or billing boundaries", async t => {
  const f = await fixture(t);
  const { owner } = f;
  const machine = await f.launch();
  f.signals = Array.from({ length: 53 }, () => ({ id: randomUUID(), kind: "completed" }));
  f.cursor = f.signals.at(-1).id;
  await f.tick();
  const first = await owner("taskFeed");
  assert.equal(first.items.length, 50);
  assert.equal(first.unread, 53);
  assert.equal(first.before, first.items[49].id);
  const second = await owner("taskFeed", { before: first.before });
  assert.equal(second.items.length, 3);
  assert.equal(second.before, null);
  assert.equal(new Set([...first.items, ...second.items].map(item => item.id)).size, 53);
  const overview = await f.overview(owner);
  assert.equal(overview.feed.latest.length, 12);
  assert.equal(overview.feed.cursor, first.items[0].id);
  const { id: workspace } = await owner("workspace", { name: "Other" });
  await f.store().run("UPDATE workspaces SET plan='plus',period=?,expires=? WHERE id=?", now(), now() + 3600, workspace);
  const ids = first.items.map(row => row.id);
  await owner("taskMarkRead", { workspace, ids }, 403);
  await owner("taskFeed", { workspace, machine }, 403);
  await owner("taskFeed", { before: -1 }, 400);
  await owner("taskMarkRead", { ids: [...ids, 2147483647] }, 403);
  assert.equal((await owner("taskFeed")).unread, 53);
  await owner("taskMarkRead", { ids });
  assert.equal((await f.overview(owner)).feed.unread, 3);
  await f.client()("taskFeed", { machine }, 401);
  await f.store().run("UPDATE workspaces SET expires=?", now() - 1);
  await owner("taskFeed", { machine }, 402);
  assert.equal((await f.overview(owner)).feed, undefined);
});

test("a stale worker sample cannot attach to a different session or a deleted machine", async t => {
  const f = await fixture(t);
  const machine = await f.launch();
  const entered = Promise.withResolvers(), finish = Promise.withResolvers();
  f.hold = async () => { entered.resolve(); await finish.promise; };
  const tick = f.signal("completed");
  await entered.promise;
  await f.store().run("UPDATE machines SET session=? WHERE id=?", randomUUID(), machine);
  finish.resolve();
  await tick;
  await f.tick();
  assert.equal((await f.owner("taskFeed")).unread, 0);
  await f.signal("failed");
  assert.equal((await f.owner("taskFeed")).unread, 1);
  await f.owner("delete", { id: machine });
  await f.tick();
  assert.equal((await f.owner("taskFeed")).unread, 0);
});

test("the hosted preview cannot collect machine activity", async t => {
  const f = await fixture(t, { preview: true });
  assert.equal((await f.owner("overview")).taskActivity, false);
  await f.owner("taskFeed", {}, 403);
  await f.tick();
  assert.equal(f.calls.length, 0);
});

test("a fast local agent reply creates one notification without opening the chat", async t => {
  const f = await fixture(t, { driver: await local() });
  const machine = await f.launch();
  for (let i = 0; i < 60; i++) {
    await f.tick();
    if ((await f.owner("taskFeed")).unread) break;
    await wait(50);
  }
  await f.tick();
  const result = await f.owner("taskFeed");
  assert.deepEqual(result.items.map(row => [row.machine, row.kind]), [[machine, "completed"]]);
});
