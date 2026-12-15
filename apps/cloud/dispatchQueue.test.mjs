import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { database } from "./database.mjs";
import { dispatchQueue, dispatchSchema } from "./dispatchQueue.mjs";
import { Refusal } from "./plans.mjs";

const refused = status => error => error instanceof Refusal && error.status === status;
const start = 1_800_000_000;
const job = (options = {}) => ({
  workspace: "w1", member: "member", keyId: "issuer", requestId: randomUUID(), action: "create",
  machine: null, prompt: "Private text for the agent", expires: start + 3600, ...options,
});

async function setup(t) {
  const host = process.env.CARBON_TEST_PG_SOCKET;
  let drop, url;
  if (host) {
    assert(host.startsWith("/"));
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const name = "dispatch_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + name);
    url = "postgres:///" + name + "?host=" + encodeURIComponent(host);
    drop = async () => {
      try { await admin.query("DROP DATABASE " + name); }
      finally { await admin.end(); }
    };
  }
  const store = database(":memory:", url);
  t.after(async () => { try { await store.close(); } finally { await drop?.(); } });
  await store.exec(`CREATE TABLE workspaces(id TEXT PRIMARY KEY);
    INSERT INTO workspaces VALUES('w1'),('w2'),('w3'),('w4'),('w5'),('w6'),('w7'),('w8'),('w9');
    ${dispatchSchema}`);
  let at = start;
  const secret = randomBytes(32).toString("base64url");
  const queue = (key = secret) => dispatchQueue(store, key, () => at);
  return { store, queue, advance(seconds) { at += seconds; },
    row: id => store.one("SELECT * FROM dispatch_jobs WHERE id=?", id),
    audit: id => store.all("SELECT * FROM dispatch_audit WHERE job=? ORDER BY at,attempt,state", id) };
}

test("one scoped receipt survives concurrent retries, worker restart and completion without exposing prompts", async t => {
  const f = await setup(t);
  const q = f.queue();
  const request = job();
  const copies = await Promise.all(Array.from({ length: 8 }, () => f.queue().enqueue(request)));
  const { id } = copies[0];
  const queued = { id, requestId: request.requestId, action: "create", state: "queued", status: null, taskId: null };
  for (const copy of copies) assert.deepEqual(copy, queued);
  assert.deepEqual(await q.lookup(request), queued);
  for (const other of [{ workspace: "w2" }, { member: "other" }, { keyId: "other" }, { keyId: undefined }, { requestId: randomUUID() }]) {
    await assert.rejects(q.lookup({ ...request, ...other }), refused(404));
  }
  for (const changes of [{ prompt: "different" }, { keyId: "other" }, { action: "reply", machine: "task" }]) {
    await assert.rejects(q.enqueue({ ...request, ...changes }), refused(409));
  }
  await f.store.exec(dispatchSchema);
  const claim = await f.queue().claim("worker");
  assert.deepEqual(claim.job, request);
  const row = await f.row(id);
  assert.ok(row.payload && row.lease);
  const stored = JSON.stringify([row, await f.audit(id), await q.lookup(request)]);
  assert.ok(!stored.includes(request.prompt) && !stored.includes(claim.lease));
  const success = { ...queued, state: "succeeded", status: 201, taskId: "task" };
  assert.deepEqual(await q.finish(claim, { status: 201, taskId: "task" }), success);
  await assert.rejects(q.finish(claim, { status: 502 }), refused(409));
  assert.deepEqual(await q.enqueue(request), success);
  assert.deepEqual(await q.lookup(request), success);
  assert.equal((await f.row(id)).payload, null);
  assert.equal((await f.row(id)).lease, null);
  assert.deepEqual((await f.audit(id)).map(e => e.state), ["queued", "claimed", "succeeded"]);
  for (const other of [{ workspace: "w2" }, { member: "other" }]) {
    assert.notEqual((await q.enqueue({ ...request, ...other })).id, id);
  }
  await f.store.run("DELETE FROM workspaces WHERE id='w1'");
  assert.equal(await f.row(id), undefined);
  assert.deepEqual(await f.audit(id), []);
});

test("only valid task creates and replies enter the queue; ambiguous failures never requeue", async t => {
  const f = await setup(t);
  const q = f.queue();
  for (const invalid of [{ action: "run" }, { action: "reply" }, { machine: "task" }, { delivery: "queue" },
    { action: "reply", machine: "task", delivery: "restart" }, { prompt: "" }, { extra: true }]) {
    await assert.rejects(q.enqueue(job(invalid)), refused(400));
  }
  const request = job({ action: "reply", machine: "task", delivery: "steer" });
  const receipt = await q.enqueue(request);
  await assert.rejects(q.enqueue({ ...request, delivery: "queue" }), refused(409));
  const claim = await q.claim("worker");
  assert.deepEqual(claim.job, request);
  const failed = await q.finish(claim, { status: 502, taskId: "task", error: "provider text" });
  assert.deepEqual(failed, { ...receipt, state: "failed", status: 502 });
  f.advance(1000);
  assert.equal(await q.claim("worker"), null);
  assert.deepEqual(await q.enqueue(request), failed);
  assert.equal((await f.row(receipt.id)).payload, null);
  assert.ok(!JSON.stringify([await f.row(receipt.id), await f.audit(receipt.id)]).includes("provider text"));
});

test("a heartbeat extends only its exact claim; stale workers cannot finish reclaimed work", async t => {
  const f = await setup(t);
  const q = f.queue();
  const request = job({ action: "reply", machine: "task", delivery: "queue" });
  const { id } = await q.enqueue(request);
  const first = await q.claim("one");
  f.advance(44);
  await q.validate(first);
  f.advance(1);
  assert.equal(await q.claim("two"), null);
  await assert.rejects(q.validate({ ...first, lease: "not the lease" }), refused(409));
  await f.store.run(`UPDATE dispatch_jobs SET "leaseUntil"="leaseUntil"+1 WHERE id=?`, id);
  await assert.rejects(q.validate(first), refused(409));
  await f.store.run(`UPDATE dispatch_jobs SET "leaseUntil"="leaseUntil"-1 WHERE id=?`, id);
  for (const changes of [{ workspace: "w2" }, { member: "other" }, { keyId: "other" }, { requestId: "other" },
    { action: "create" }, { machine: "other" }, { delivery: "steer" }, { prompt: "different" },
    { expires: request.expires + 1 }, { other: true }]) {
    const changed = { ...first, job: { ...request, ...changes } };
    await assert.rejects(q.validate(changed), refused(409));
    await assert.rejects(q.finish(changed, { status: 200 }), refused(409));
  }
  f.advance(44);
  await assert.rejects(q.validate(first), refused(409));
  const second = await f.queue().claim("two");
  assert.equal(second.id, id);
  assert.deepEqual(second.job, request);
  assert.notEqual(second.lease, first.lease);
  await assert.rejects(q.finish(first, { status: 200 }), refused(409));
  await q.validate(second);
  f.advance(45);
  const third = await q.claim("three");
  assert.equal(third.id, id);
  f.advance(45);
  assert.equal(await q.claim("four"), null);
  assert.equal((await q.lookup(request)).state, "failed");
  assert.equal((await f.row(id)).payload, null);
  assert.deepEqual((await f.audit(id)).filter(e => e.state === "claimed").map(e => e.worker), ["one","two","three"]);
});

test("the original expiry and the 15-minute deadline each fence workers and erase payloads", async t => {
  const f = await setup(t);
  const q = f.queue();
  await assert.rejects(q.enqueue(job({ expires: start })), refused(410));
  const short = job({ expires: start + 10 });
  const long = job();
  const a = await q.enqueue(short);
  const b = await q.enqueue(long);
  const claim = await q.claim("worker");
  f.advance(9);
  await q.validate(claim);
  f.advance(1);
  await assert.rejects(q.finish(claim, { status: 200 }), refused(409));
  assert.deepEqual(await q.lookup(short), { ...a, state: "expired", status: 410 });
  f.advance(890);
  assert.deepEqual(await q.enqueue(long), { ...b, state: "expired", status: 410 });
  assert.equal(await q.claim("worker"), null);
  assert.equal((await f.row(a.id)).payload, null);
  assert.equal((await f.row(b.id)).payload, null);
  assert.deepEqual(await q.stats(), { queued: 0, claimed: 0, succeeded: 0, failed: 0, expired: 2 });
});

test("corrupt, rerouted and cross-environment work is scrubbed, not dispatched or left blocking good work", async t => {
  const f = await setup(t);
  const q = f.queue();
  const bad = [];
  for (const mutation of ["payload='truncated'", "workspace='w2'", "member='other'", "issuer='other'",
    "request='other'", "action='reply'", "digest='other'", "deadline=deadline+1"]) {
    const { id } = await q.enqueue(job());
    await f.store.run(`UPDATE dispatch_jobs SET ${mutation} WHERE id=?`, id);
    bad.push(id);
  }
  const good = await q.enqueue(job());
  const claim = await q.claim("worker");
  assert.equal(claim.id, good.id);
  await f.store.run("UPDATE dispatch_jobs SET payload='changed' WHERE id=?", claim.id);
  await assert.rejects(q.validate(claim), refused(409));
  const wrong = await q.enqueue(job());
  assert.equal(await f.queue("other environment").claim("worker"), null);
  for (const id of [...bad, good.id, wrong.id]) {
    const row = await f.row(id);
    assert.equal(row.state, "failed");
    assert.equal(row.payload, null);
    assert.equal(row.lease, null);
  }
});

test("concurrent workers respect FIFO and both claim limits; rolling back a claim rolls back its audit", async t => {
  const f = await setup(t);
  const q = f.queue();
  const first = await q.enqueue(job());
  const next = await q.enqueue(job());
  for (let n = 2; n <= 5; n++) await q.enqueue(job({ workspace: "w" + n }));
  await assert.rejects(f.store.atomic(async () => {
    assert.equal((await q.claim("aborted")).id, first.id);
    throw new Error("rollback");
  }), /rollback/);
  assert.equal((await f.audit(first.id)).length, 1);
  const claimed = (await Promise.all(Array.from({ length: 8 }, (_, i) => f.queue().claim("worker" + i)))).filter(Boolean);
  assert.equal(claimed.length, 4);
  assert.equal(new Set(claimed.map(c => c.job.workspace)).size, 4);
  assert.deepEqual(await q.stats(), { queued: 2, claimed: 4, succeeded: 0, failed: 0, expired: 0 });
  await q.finish(claimed.find(c => c.id === first.id), { status: 202 });
  assert.equal((await q.claim("available")).id, next.id);
});

test("backlog limits apply to outstanding work only, not duplicates or expired requests", async t => {
  const f = await setup(t);
  const q = f.queue();
  const request = job();
  const first = await q.enqueue(request);
  for (let i = 1; i < 32; i++) await q.enqueue(job());
  await assert.rejects(q.enqueue(job()), refused(429));
  for (let n = 2; n <= 8; n++) {
    for (let i = 0; i < 32; i++) await q.enqueue(job({ workspace: "w" + n }));
  }
  await assert.rejects(q.enqueue(job({ workspace: "w9" })), refused(429));
  assert.deepEqual(await q.enqueue(request), first);
  f.advance(900);
  assert.equal((await q.enqueue(job())).state, "queued");
  assert.deepEqual(await q.stats(), { queued: 1, claimed: 0, succeeded: 0, failed: 0, expired: 256 });
});
