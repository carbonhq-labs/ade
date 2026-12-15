import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { open, now, secret } from "./store.mjs";
import { leaseSchema } from "./leases.mjs";
import { jobSchema } from "./jobs.mjs";
import { deliverySchema } from "./delivery.mjs";
import { machines } from "./machines.mjs";
import { automations } from "./automations.mjs";

async function setup(t) {
  const host = process.env.CARBON_TEST_PG_SOCKET;
  let drop, url;
  if (host) {
    assert(host.startsWith("/"));
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const name = "leases_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + name);
    url = "postgres:///" + name + "?host=" + encodeURIComponent(host);
    drop = async () => { await admin.query("DROP DATABASE " + name); await admin.end(); };
  }
  const store = open(":memory:", url);
  t.after(async () => { await store.close(); await drop?.(); });
  await store.exec(`CREATE TABLE "user"(id TEXT PRIMARY KEY,name TEXT,email TEXT);
    INSERT INTO "user" VALUES('owner','Owner','owner@example.test'),('member','Guest','member@example.test');`);
  await store.initialize();
  await store.exec(leaseSchema + jobSchema + deliverySchema);
  const user = { id: "owner", name: "Owner" };
  const { id } = await store.create("Team", user.id);
  const start = now();
  t.mock.method(Date, "now", () => f.at * 1000);
  const f = { store, at: start, start, live: new Map(), extended: [], launches: 0, cancellations: 0, reconnects: 0,
    working: false, waiting: false, queued: [], sent: [], credentials: true };
  await store.run(`UPDATE workspaces SET plan='plus',period=?,expires=? WHERE id=?`, start, start + 86400, id);
  await store.run(`INSERT INTO members VALUES(?, 'member')`, id);
  const w = await store.access(id, user.id);
  const driver = {
    requiresModel: true,
    async start(m, repo, deadline, key, save) {
      await save("bx_" + m.id);
      f.live.set(m.id, { token: m.gatewayToken, deadline, connected: true });
      if (m.beforeInitialSend) {
        await m.beforeInitialSend("session");
        if (f.initialAckLost) throw new Error("Unknown initial response");
      }
      return "session";
    },
    async renew(m, deadline) {
      if (f.failRenew) throw new Error("Could not extend");
      f.extended.push([m.id, deadline]);
      f.live.get(m.id).deadline = deadline;
    },
    async providerInfo(m) { return { state: f.expired ? "stopped" : "running", deadline: f.live.get(m.id)?.deadline }; },
    connected(machine) { return !!f.live.get(machine)?.connected; },
    async reconnect(m, credential) {
      assert(await credential());
      assert.equal(f.live.get(m.id).token, m.gatewayToken);
      f.live.get(m.id).connected = true;
      f.reconnects++;
    },
    async stop(m) {
      if (f.stopFailed) throw new Error("Stop not confirmed");
      if (f.expired) f.queued = [];
      f.live.delete(m.id);
      return f.expiredAt;
    },
    async pulse() {
      if (f.stale) { f.stale = false; throw new Error("Connection reset"); }
      return { working: f.working, waiting: f.waiting, queued: f.queued };
    },
    async chat(m, text, task, delivery) {
      if (text) f.sent.push(text);
      if (f.loseAck) throw new Error("Interrupted");
      if (delivery === "queue") {
        const queuedId = randomUUID();
        f.queued.push({ id: queuedId, text });
        return { queuedId };
      }
      return { outcomes: f.outcomes };
    },
    async control() { return {}; },
    async startJob() {
      f.launches++;
      if (f.loseAck) throw new Error("Unknown launch result");
      return "123";
    },
    async cancelJob() { f.cancellations++; },
    async jobStatus() { return f.jobStatus ?? { running: true }; },
  };
  const authSecret = secret();
  const build = () => machines(store, driver, { read: async () => f.credentials }, {}, { authSecret });
  let fleet = build();
  return Object.assign(f, {
    w,
    scheduler: () => automations(store, fleet, {}),
    create: async (options = {}) => (await fleet.act(w, user, "create", { name: "Build", kind: "task", size: "large", ...options })).id,
    act: (machine, action, data, member = user) => fleet.act(w, member, action, { id: machine, ...data }),
    row: machine => store.one("SELECT * FROM machines WHERE id=?", machine),
    lease: machine => store.one("SELECT * FROM machine_leases WHERE machine=?", machine),
    advance(seconds) { f.at += seconds; return fleet.sweep(); },
    async restart(crashed = false) {
      if (!crashed) await fleet.sweep(true);
      for (const vm of f.live.values()) vm.connected = false;
      fleet = build();
      await fleet.sweep();
    },
  });
}

test("75-minute build extends Boat twice, recovers its tunnels and sleeps with no extra reservation", async t => {
  const f = await setup(t);
  const id = await f.create();
  const job = { requestId: randomUUID(), command: "pnpm build", timeout: 5400 };
  await f.act(id, "jobStart", job);
  for (let minute = 1; minute <= 75; minute++) {
    if (minute === 28) f.live.get(id).connected = false;
    if (minute === 43) await f.restart();
    if (minute === 75) f.jobStatus = { running: false, exitCode: 0, output: "success" };
    await f.advance(60);
    assert(f.live.get(id)?.deadline > f.at);
    assert.equal((await f.row(id)).deadline, f.live.get(id).deadline);
  }
  assert.equal(f.launches, 1);
  assert.equal(f.reconnects, 2);
  assert.equal(f.extended.length, 2);
  assert.equal((await f.act(id, "jobList")).jobs[0].state, "succeeded");
  await f.advance(105);
  await f.act(id, "read");
  await f.advance(15);
  assert.equal((await f.row(id)).state, "stopped");
  assert.match((await f.lease(id)).reason, /inactivity/);
  const cost = 77 * 60 * 4;
  assert.deepEqual(await f.store.allowance(f.w), { used: cost, reserved: cost });
  assert.equal((await f.store.all("SELECT * FROM usage")).length, 1);
  await f.act(id, "resume");
  await f.act(id, "jobStart", job);
  assert.equal(f.launches, 1);
});

test("concurrent renewals cannot spend the last weighted minutes twice", async t => {
  const f = await setup(t);
  const ids = await Promise.all([f.create(), f.create({ kind: "atom" })]);
  const budget = 30000 * 60;
  const consumed = budget - (3600 + 120) * 4;
  await f.store.run(`INSERT INTO usage(machine,workspace,period,started,"end",weight) VALUES(?,?,?,?,?,1)`,
    ids[0], f.w.id, f.w.period, f.at - consumed, f.at);
  f.working = true;
  await Promise.all([f.advance(1650), f.advance(0)]);
  assert.equal(f.extended.length, 1);
  assert.equal((await f.store.allowance(f.w)).reserved, budget);
  await assert.rejects(f.create(), { status: 402 });
  await f.advance(150);
  assert.equal(f.live.size, 1);
  await f.advance(120);
  assert.equal(f.live.size, 0);
  assert.deepEqual(await f.store.allowance(f.w), { used: budget, reserved: budget });
});

test("interactive use, preview, held asks and bounded keep-awake are independent of polling", async t => {
  const f = await setup(t);
  const id = await f.create();
  for (const kind of ["interactive", "preview"]) {
    await f.advance(100);
    await f.act(id, "presence", { kind });
  }
  f.waiting = true;
  await f.advance(130);
  assert.equal((await f.lease(id)).waiting, 1);
  f.waiting = false;
  await f.act(id, "keepAwake", { enabled: true });
  assert.equal((await f.lease(id)).awake, f.at + 14400);
  for (let i = 0; i < 119; i++) await f.advance(120);
  assert.equal(f.live.size, 1);
  await f.advance(120);
  assert.equal(f.live.size, 0);
});

test("provider expiry interrupts a job and queued prompts without replay or duplicate launches", async t => {
  const f = await setup(t);
  const id = await f.create();
  await f.act(id, "send", { delivery: "queue", prompt: "do this only once" });
  await f.act(id, "jobStart", { command: "build", requestId: randomUUID(), timeout: 21600 });
  const saved = await f.store.one("SELECT * FROM pending_prompts");
  assert(!JSON.stringify(saved).includes("do this only once"));
  f.expired = true;
  f.expiredAt = f.at + 45;
  await f.advance(60);
  assert.equal((await f.store.allowance(f.w)).reserved, 45 * 4);
  assert.match((await f.lease(id)).reason, /Boat stopped/);
  assert.equal((await f.act(id, "jobList")).jobs[0].state, "interrupted");
  f.expired = false;
  await f.act(id, "resume");
  const { prompts } = await f.act(id, "pending");
  assert.equal(prompts[0].state, "interrupted");
  assert.equal(prompts[0].text, "do this only once");
  await f.act(id, "dismissPending", { promptId: prompts[0].id });
  assert.deepEqual((await f.act(id, "pending")).prompts, []);
  assert.equal(f.sent.length, 1);
  assert.equal(f.launches, 1);
});

test("lost prompt acknowledgement is visible only to the owner; collaborators cannot run commands or grant permission", async t => {
  const f = await setup(t);
  const id = await f.create({ audience: "workspace" });
  const member = { id: "member", name: "Guest" };
  f.loseAck = true;
  await assert.rejects(f.act(id, "send", { prompt: "once" }));
  assert.equal((await f.act(id, "pending")).prompts[0].state, "uncertain");
  for (const action of ["pending", "jobStart", "jobList", "jobCancel", "keepAwake", "control"])
    await assert.rejects(f.act(id, action, { op: "permission" }, member), { status: 403 });
  await f.act(id, "control", { op: "interrupt" }, member);
  await assert.rejects(f.act(id, "jobStart", { command: "build", requestId: randomUUID(), timeout: 600 }), { stopMachine: true });
  assert.equal((await f.row(id)).state, "stopped");
  await f.advance(15);
  assert.equal(f.launches, 1);
  assert.equal(f.sent.length, 1);
});

test("unconfirmed renewal stops the VM and releases unused time only after cleanup", async t => {
  const f = await setup(t);
  const id = await f.create();
  f.working = f.failRenew = f.stopFailed = true;
  await f.advance(1650);
  assert.equal((await f.row(id)).state, "stopping");
  assert.equal((await f.store.allowance(f.w)).reserved, (1650 + 1800) * 4);
  f.stopFailed = false;
  await f.advance(10);
  assert.equal(f.live.size, 0);
  assert.equal((await f.store.allowance(f.w)).reserved, 1660 * 4);
});

test("a worker dying between Boat extend and commit finishes the existing reservation exactly once", async t => {
  const f = await setup(t);
  const id = await f.create();
  f.working = true;
  const until = f.start + 3420;
  await f.store.run(`UPDATE usage SET "end"=? WHERE machine=?`, until, id);
  await f.store.run("UPDATE machine_leases SET extending=? WHERE machine=?", until, id);
  f.live.get(id).deadline = until;
  f.at += 1810;
  await f.restart(true);
  assert.equal((await f.row(id)).deadline, until);
  assert.equal((await f.lease(id)).extending, null);
  assert.equal((await f.store.allowance(f.w)).reserved, 3420 * 4);
  assert.deepEqual(f.extended, [[id, until]]);
  assert.equal(f.reconnects, 1);
});

test("a warm resume keeps the live child queue separate from recovery and the main composer", async t => {
  const f = await setup(t);
  const id = await f.create({ kind: "atom" });
  const child = { task: "child" };
  await f.act(id, "send", { ...child, delivery: "queue", prompt: "child work" });
  await f.act(id, "stop");
  assert.equal((await f.act(id, "pending", child)).prompts[0].state, "interrupted");
  await f.act(id, "resume");
  assert.deepEqual((await f.act(id, "pending")).prompts, []);
  assert.equal((await f.act(id, "pending", child)).prompts[0].state, "queued");
  f.queued = [];
  await f.advance(15);
  assert.deepEqual((await f.act(id, "pending", child)).prompts, []);
  assert.equal(f.sent.length, 1);
});

test("steering a message without confirmation it left the queue keeps its recovery record", async t => {
  const f = await setup(t);
  const id = await f.create();
  const { queuedId } = await f.act(id, "send", { delivery: "queue", prompt: "still held" });
  await f.act(id, "control", { op: "steerQueued", messageId: queuedId });
  await f.act(id, "stop");
  const { prompts } = await f.act(id, "pending");
  assert.deepEqual(prompts.map(p => [p.state, p.text]), [["interrupted", "still held"]]);
});

test("stale tunnels reconnect without sending and regular heartbeats still notice provider expiry", async t => {
  const f = await setup(t);
  const id = await f.create();
  f.stale = f.working = true;
  await f.advance(15);
  assert.equal(f.reconnects, 1);
  assert.equal(f.sent.length, 0);
  f.expired = true;
  for (let n = 0; n < 4; n++) await f.advance(15);
  assert.equal(f.live.size, 0);
  assert.match((await f.lease(id)).reason, /Boat stopped/);
});

test("continuous agent work stops after six hours even across renewals and restarts", async t => {
  const f = await setup(t);
  const id = await f.create();
  f.working = true;
  await f.advance(15);
  for (let n = 0; n < 144; n++) {
    if (n === 100) await f.restart(true);
    assert.equal(f.live.size, 1);
    await f.advance(150);
  }
  assert.equal(f.live.size, 0);
  assert.match((await f.lease(id)).reason, /six-hour/);
  assert.equal((await f.store.allowance(f.w)).reserved, (21600 + 15) * 4);
});

test("lost first-send acknowledgement preserves the disk and whole prompt but cannot launch it twice", async t => {
  const f = await setup(t);
  f.initialAckLost = true;
  const name = "Check this work. ".repeat(10).trim();
  await assert.rejects(f.create({ name }), /Unknown initial/);
  const m = await f.store.one("SELECT * FROM machines");
  assert.equal(m.state, "stopped");
  assert(m.provider);
  await f.act(m.id, "resume");
  const { prompts } = await f.act(m.id, "pending");
  assert.equal(prompts[0].text, name);
  assert.equal(prompts[0].state, "uncertain");
  assert.equal(f.sent.length, 0);
});

test("automation history recovers on restart and completion leaves a concurrent supervised job alone", async t => {
  const f = await setup(t);
  const id = await f.create();
  await f.scheduler();
  await f.store.run(`INSERT INTO schedules VALUES('check',?,'owner','owner','Build','build',NULL,'large','claude_code','anthropic',900,1,'Active',?)`, f.w.id, f.at + 900);
  await f.store.run(`INSERT INTO schedule_runs VALUES('run','check',?,NULL,?,'Running')`, f.at, id);
  await f.act(id, "jobStart", { requestId: randomUUID(), command: "pnpm test", timeout: 600 });
  await f.restart(true);
  f.outcomes = { run: "success" };
  await (await f.scheduler()).tick();
  assert.equal((await f.store.one("SELECT state FROM schedule_runs")).state, "Completed");
  assert.equal(f.cancellations, 0);
  assert.equal(f.live.size, 1);
  assert.equal(f.launches, 1);
});
