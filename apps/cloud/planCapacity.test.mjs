import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { privateTaskDriver } from "./boat.mjs";
import { leaseSchema, leases } from "./leases.mjs";
import { plans, now } from "./plans.mjs";
import { acquireWorker } from "./splitDeployment.mjs";
import { open } from "./store.mjs";

async function fixture(t, plan) {
  const store = open(":memory:");
  t.after(() => store.close());
  await store.exec(`CREATE TABLE "user"(id TEXT PRIMARY KEY); INSERT INTO "user" VALUES('owner'),('member');`);
  await store.initialize();
  await store.exec(leaseSchema);
  const { id } = await store.create("Team", "owner");
  await store.run("INSERT INTO members VALUES(?,'member')", id);
  let at = now();
  await store.run("UPDATE workspaces SET plan=?,period=?,expires=? WHERE id=?", plan, at, at + 86400, id);
  const lease = leases(store, { meteredStarts: true }, randomUUID(), () => at);
  const start = (user = "owner", machine = randomUUID()) => store.atomic(async () => {
    const w = await store.access(id, user, false, true);
    await store.run(`INSERT INTO machines(id,workspace,creator,name,kind,size,weight,state,created,audience)
      VALUES(?,?,?,'task','task','small',1,'stopped',?,'private') ON CONFLICT DO NOTHING`, machine, id, user, at);
    await lease.reserve(w, { id: machine, weight: 1, size: "small" });
    return machine;
  });
  return { id, store, start, advance(seconds) { at += seconds; } };
}

for (const [id, dollars, minutes, concurrentSandboxes, startsPerMinute, savedSnapshots] of [
  ["plus", 15, 10000, 10, 3, 3],
  ["pro", 50, 50000, 50, 8, 10],
  ["max", 100, 150000, 150, 15, 25],
]) {
  test(`${id} shares one rolling start allowance and concurrency limit across members`, async t => {
    const plan = plans.find(p => p.id === id);
    assert.deepEqual(plan, { id, name: `Carbon ${id[0].toUpperCase()}${id.slice(1)}`, dollars, minutes,
      concurrentSandboxes, startsPerMinute, savedSnapshots });
    const f = await fixture(t, id);
    const { store, start } = f;
    const results = await Promise.allSettled(Array.from({ length: startsPerMinute + 2 },
      (_, n) => start(n % 2 ? "owner" : "member")));
    const started = results.filter(r => r.status === "fulfilled");
    assert.equal(started.length, startsPerMinute);
    assert.deepEqual(results.filter(r => r.status === "rejected").map(r => r.reason.status), [429, 429]);
    assert.equal((await store.all("SELECT * FROM usage")).length, startsPerMinute);
    const stopped = started[0].value;
    await store.run("UPDATE machines SET state='stopped' WHERE id=?", stopped);
    await store.run(`UPDATE usage SET "end"=started WHERE machine=?`, stopped);
    f.advance(59);
    await assert.rejects(start("member", stopped), { status: 429 });
    f.advance(1);
    await start("member", stopped);
    for (let n = startsPerMinute; n < concurrentSandboxes; n++) {
      f.advance(60);
      await start();
    }
    f.advance(60);
    await assert.rejects(start(), { status: 429 });
    await store.run("UPDATE machines SET state='stopping' WHERE id=?", stopped);
    await assert.rejects(start(), { status: 429 });
    await store.run("UPDATE machines SET state='stopped' WHERE id=?", stopped);
    await start();
    assert.equal((await store.all("SELECT * FROM machines WHERE state='starting'")).length, concurrentSandboxes);
  });
}

test("shared Boat windows and the supervised ceiling constrain even a Max workspace", async t => {
  const { id, store, start } = await fixture(t, "max");
  await store.exec(`CREATE TABLE split_runtime(id INTEGER PRIMARY KEY,owner TEXT,heartbeat INTEGER,expires INTEGER);
    INSERT INTO split_runtime VALUES(1,NULL,NULL,0);`);
  const limits = { activeSandboxes: 2, creationRatePerMinute: 1, creationRequestsPerHour: 1, creationRequestsPerDay: 1 };
  const options = { delivery: true, limits: () => limits };
  const worker = await acquireWorker(store, false, options);
  assert(await worker.available(id));
  assert(!await worker.available(id, 1));
  await start();
  assert(!await worker.available(id));
  for (const [age, allowed] of [[61, false], [3601, false], [86401, true]]) {
    await store.run("UPDATE usage SET started=?", now() - age);
    assert.equal(await worker.available(id), allowed);
  }
  await worker.release();
  const supervised = await acquireWorker(store, false, { ...options, supervised: true });
  assert(!await supervised.available(id));
  await assert.rejects(supervised.capacity(id), { status: 429 });
  await supervised.release();
});

test("a hosted v7 worker refuses missing, partial or unsupported provider limits before serving", async () => {
  const limits = { activeSandboxes: 100, creationRatePerMinute: 12, creationRequestsPerHour: 60, creationRequestsPerDay: 200 };
  const config = { deployment: "beta-test", delivery: true, workerSecret: randomUUID() };
  for (const currentLimits of [undefined, {}, ...Object.keys(limits).flatMap(k =>
    [undefined, null, -1, 0, "unlimited"].map(value => ({ ...limits, [k]: value })))]) {
    const boat = async () => JSON.stringify({ currentLimits, machineTypes: [{ type: "small", available: true }] });
    await assert.rejects(privateTaskDriver(async () => {}, { boat }, config), /Check Boat fleet limits/);
  }
});
