import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { automations } from "./automations.mjs";
import { chat } from "./carbon.mjs";
import { deliverySchema } from "./delivery.mjs";
import { leaseSchema } from "./leases.mjs";
import { machines } from "./machines.mjs";
import { now, requireThat } from "./plans.mjs";
import { recipeSchema } from "./recipes.mjs";
import { chatSchema, splitChats } from "./splitChats.mjs";
import { hostedDelivery } from "./splitDelivery.mjs";
import { open, secret } from "./store.mjs";
import { taskActivity } from "./taskActivity.mjs";

const repo = "fixture/sample", base = "main", baseSha = "a".repeat(40);
const b64 = text => Buffer.from(text).toString("base64");

async function fixture(t) {
  const db = open(":memory:");
  t.after(db.close);
  await db.exec('CREATE TABLE "user"(id TEXT PRIMARY KEY); INSERT INTO "user" VALUES(\'owner\')');
  await db.initialize();
  await db.exec(deliverySchema + leaseSchema + chatSchema + recipeSchema);
  const config = { delivery: true, encryptionSecret: secret() };
  await automations(db, null, {}, { authSecret: secret() });
  const user = { id: "owner" };
  const w = await db.create("Test", user.id);
  await db.run("UPDATE workspaces SET plan='plus',period=1,expires=?", now() + 86400);
  await db.run("INSERT INTO projects VALUES('project',?,?,?,'private')", w.id, user.id, repo);
  const state = { pushes: 0, opens: 0, resumes: 0, prompts: [], tests: 0, replies: 0, merges: 0, jobs: [] };
  const check = async () => requireThat(!state.signedOut, "Sign in again.", 403);
  const guard = async () => requireThat(!state.lost, "Worker lease lost.", 503);
  const store = { ...db, async access(...args) {
    await guard();
    const row = await db.access(...args);
    requireThat(!state.revoked, "Entitlement expired.", 402);
    return { ...row, verifiedUntil: row.expires };
  } };
  const models = { read: async () => "fixture-only" };
  const driver = {
    requiresVerifiedLease: true,
    async start(m, repo, deadline, key, save) {
      await save("fixture");
      if (m.session) {
        state.resumes++;
        await m.config.checkpoint();
        return m.session;
      }
      await m.onCheckout?.({ base, baseSha });
      const session = randomUUID();
      await m.beforeInitialSend?.(session);
      return session;
    },
    async stop() {},
    async changes() {
      return { changes: state.files ?? [{ path: "file.txt", content: b64(state.content ?? "edit " + state.prompts.length), original: null }] };
    },
    async chat(m, prompt) {
      if (prompt) {
        state.beforeSend?.();
        await m.beforeReply();
        state.prompts.push(prompt);
      }
      const last = state.prompts.at(-1);
      if (last && state.repairStop) return chat({}, m);
      const run = last?.match(/\[Automation run (.+)\]$/)?.[1];
      return { session: m.session, working: false, outcomes: run ? { [run]: "success" } : {},
        messages: last ? [{ role: "user", text: last }] : [] };
    },
    async testTask(m, command) {
      assert.equal(command, "pnpm test");
      state.tests++;
      return true;
    },
  };
  const pr = { base, state: "open", checks: [{ name: "test", state: "success" }], reviews: [], feedback: [], mergeable: true };
  const publisher = async ({ guard }) => ({
    author: "fixture[bot]", login: "reader", userId: 1, repoId: "2", installationId: 3,
    ref: async branch => branch === base ? baseSha : pr.head ?? null,
    verifyBase: async () => {},
    async createBranch(branch, head) {
      await guard();
      Object.assign(pr, { branch, head });
    },
    async commit(branch, parent, title, edits) {
      await state.beforeCommit?.();
      await guard();
      state.lastCommit = { parent, edits };
      pr.head = String(++state.pushes).repeat(40);
      return pr.head;
    },
    find: async () => state.opens ? 12 : null,
    async open(branch, base, title, draft) {
      await guard();
      if (state.failOpen) throw new Error("PR not created");
      state.opens++;
      pr.draft = draft;
      if (state.lostResponse) throw new Error("Private provider error " + "x".repeat(2000));
      return 12;
    },
    status: async () => structuredClone(pr),
    async reply() { await guard(); state.replies++; },
    async merge() { await guard(); state.merges++; pr.state = "merged"; },
  });
  let engine;
  const activity = taskActivity(store, driver, true);
  const environment = { invalid: async () => false, ready: async () => {}, boot: async () => ({ repositories: [{ branch: base }] }) };
  const fleet = machines(store, driver, models, environment, {
    workerGuard: guard, authSecret: config.encryptionSecret, activity, checkout: (...args) => engine.checkout(...args),
    workerCapacity: async () => requireThat(!state.full, "Fleet capacity reached.", 429),
  });
  const app = { chats: splitChats(store, secret()) };
  const restart = () => engine = hostedDelivery({ app, store, fleet, driver, models, activity, publisher, config, guard,
    shared: async () => !!state.shared, enqueue: async row => state.jobs.push({ ...row }) });
  restart();
  const { id } = await fleet.act(w, user, "create", { kind: "task", name: "Edit", project: "project", size: "small" });
  const call = (action, data) => engine.dispatch(action, w, user, { id, ...data }, check);
  async function publish(auto = false) {
    const { head, change } = await call("deliveryDiff");
    return call("deliveryPublish", { head, digest: change.digest, title: "Edit", draft: false, auto, testCommand: "pnpm test" });
  }
  async function due() {
    await db.run("UPDATE task_delivery SET due=0 WHERE machine=?", id);
    await engine.maintain();
    return state.jobs.at(-1);
  }
  return { state, id, db, pr, call, publish, due, restart, engine: () => engine, stop: () => fleet.act(w, user, "stop", { id }) };
}

test("only an owner's private GitHub task gets a delivery record", async t => {
  const f = await fixture(t);
  const m = await f.db.one("SELECT * FROM machines WHERE id=?", f.id);
  await f.db.run("DELETE FROM task_delivery");
  const checkout = task => f.engine().checkout(task, repo, { base, baseSha });
  for (const kind of ["atom", "review"]) await checkout({ ...m, kind });
  await f.db.run("UPDATE projects SET audience='workspace'");
  await checkout(m);
  await f.db.run("UPDATE projects SET audience='private'");
  f.state.shared = true;
  await checkout(m);
  f.state.shared = false;
  await f.db.run("INSERT INTO schedule_runs(id,machine,state,started) VALUES('run',?,'Starting',0)", m.id);
  await checkout(m);
  assert.equal(await f.db.one("SELECT 1 FROM task_delivery"), undefined);
});

test("reply and merge require the reviewed head; only manual green confirmation merges", async t => {
  const f = await fixture(t);
  const { head } = await f.publish();
  f.pr.reviews.push({ comment: 7, body: "Bearer abcdefghijklmnop", author: "Reviewer", state: "COMMENTED" });
  const result = await f.call("deliveryReply", { head, comment: 7, body: "Done" });
  assert.doesNotMatch(JSON.stringify(result), /abcdefghijklmnop/);
  assert.equal(f.state.replies, 1);
  await assert.rejects(f.call("deliveryMerge", { head }), { status: 409 });
  await assert.rejects(f.call("deliveryMerge", { head: baseSha, confirm: true }), { status: 409 });
  f.pr.checks[0].state = "pending";
  await assert.rejects(f.call("deliveryMerge", { head, confirm: true }), { status: 409 });
  f.pr.checks[0].state = "success";
  assert.equal(f.state.merges, 0);
  assert.equal((await f.call("deliveryMerge", { head, confirm: true })).state, "merged");
  assert.equal(f.state.merges, 1);
});

test("the task needs its confirmed reservation, original project and a safe diff", async t => {
  const f = await fixture(t);
  f.state.content = "password = abcdefghijkl";
  await assert.rejects(f.call("deliveryDiff"), /Remove credentials/);
  await f.db.run("UPDATE projects SET repo='fixture/other'");
  await assert.rejects(f.call("deliveryStatus"), { status: 403 });
  await f.db.run("UPDATE projects SET repo=?", repo);
  await f.db.run("DELETE FROM usage");
  await assert.rejects(f.call("deliveryStatus"), /reservation/);
});

for (const [key, status] of [["signedOut", 403], ["shared", 403], ["revoked", 402], ["lost", 503]]) {
  test(`a final publisher guard rejects a change to ${key} without replay`, async t => {
    const f = await fixture(t);
    f.state.beforeCommit = () => { f.state[key] = true; };
    await assert.rejects(f.publish(true), { status });
    f.state[key] = false;
    await f.engine().runQueued(await f.due());
    assert.equal(f.state.pushes, 0);
    assert.equal(f.state.opens, 0);
    assert.equal((await f.call("deliveryStatus")).auto, false);
  });
}

test("a dropped PR response is inspected after restart, not replayed", async t => {
  const f = await fixture(t);
  f.state.lostResponse = true;
  await assert.rejects(f.publish(true), error => error.status === 502 && !error.message.includes("Private provider"));
  f.restart();
  await f.engine().runQueued(await f.due());
  const result = await f.call("deliveryStatus");
  assert.equal(result.number, 12);
  assert.equal(result.auto, false);
  assert.equal(f.state.opens, 1);
  assert.equal(f.state.pushes, 1);
});

for (const result of ["accepted", "absent", "retargeted"]) {
  test(`an interrupted PR-only retry is reconciled without replay: ${result}`, async t => {
    const f = await fixture(t);
    f.state.failOpen = true;
    await assert.rejects(f.publish(), { status: 502 });
    f.restart();
    await f.engine().runQueued(await f.due());
    const parent = f.pr.head;
    assert.equal((await f.call("deliveryDiff")).change.openOnly, true);
    f.state.failOpen = result === "absent";
    f.state.lostResponse = !f.state.failOpen;
    await assert.rejects(f.publish(true), { status: 502 });
    f.restart();
    f.state.failOpen = false;
    f.state.lostResponse = false;
    if (result === "retargeted") f.pr.base = "other";
    await f.engine().runQueued(await f.due());
    const status = await f.call("deliveryStatus");
    assert.equal(status.head, parent);
    assert.equal(status.auto, false);
    assert.equal(f.state.pushes, 1);
    assert.equal(f.state.opens, result === "absent" ? 0 : 1);
    if (result === "retargeted") {
      assert.equal(status.hold, true);
      assert.equal(status.number, undefined);
    } else if (result === "accepted") {
      assert.equal(status.number, 12);
      assert.equal(status.state, "open");
      const row = await f.db.one("SELECT pr,due FROM task_delivery WHERE machine=?", f.id);
      assert.equal(row.pr, 12);
      assert(row.due > 0);
    } else {
      assert.equal(status.state, "unpublished");
      assert.equal((await f.call("deliveryDiff")).change.openOnly, true);
      assert.equal((await f.publish()).number, 12);
      assert.equal(f.state.pushes, 1);
    }
  });
}

test("after a push without a PR, review and commit the exact patch against the recovered head", async t => {
  const f = await fixture(t);
  f.state.failOpen = true;
  await assert.rejects(f.publish(true), { status: 502 });
  const parent = f.pr.head;
  f.restart();
  await f.engine().runQueued(await f.due());
  f.state.failOpen = false;
  const retry = await f.call("deliveryDiff");
  assert.equal(retry.head, parent);
  assert.equal(retry.change.openOnly, true);
  assert.equal(retry.auto, false);
  const added = { path: "other.txt", original: null, content: b64("replacement") };
  f.state.files = [added];
  const { head, change } = await f.call("deliveryDiff");
  assert.equal(head, parent);
  assert.deepEqual(change.files, ["file.txt", "other.txt"]);
  assert.match(change.diff, /-edit 0/);
  assert.match(change.diff, /\+replacement/);
  const approval = { head, digest: change.digest, title: "Replace file", draft: true };
  await assert.rejects(f.call("deliveryPublish", { ...approval, head: baseSha }), /Head changed/);
  await assert.rejects(f.call("deliveryPublish", { ...approval, digest: retry.change.digest }), /Changes moved/);
  assert.equal(f.state.pushes, 1);
  assert.equal(f.state.opens, 0);
  await f.call("deliveryPublish", approval);
  assert.deepEqual(f.state.lastCommit, { parent, edits: [
    { path: "file.txt", original: b64("edit 0"), content: null }, added,
  ] });
  assert.equal(f.state.pushes, 2);
  assert.equal(f.state.opens, 1);
});

test("maintenance queues stable references; only fresh claimed work resumes, sends and tests twice", async t => {
  const f = await fixture(t);
  await f.publish(true);
  await f.stop();
  f.pr.feedback.push({ id: "1", text: "Fix the failing test." });
  const ref = await f.due();
  await f.engine().maintain();
  assert.deepEqual(f.state.jobs, [ref, ref]);
  assert.deepEqual(Object.keys(ref).sort(), ["due", "id", "member", "revision", "workspace"]);
  await f.engine().runQueued({ ...ref, member: "other" });
  await f.engine().runQueued({ ...ref, revision: ref.revision + 1 });
  await f.engine().expireQueued(ref);
  await f.engine().runQueued(ref);
  assert.equal(f.state.resumes, 0);
  const next = await f.due();
  await f.engine().runQueued(next);
  assert.equal(f.state.resumes, 1);
  assert.equal(await f.engine().pending(f.id), true);
  assert.equal(f.state.prompts.length, 1);
  f.restart();
  await f.engine().runQueued(next);
  assert.equal(f.state.tests, 0);
  await f.engine().runQueued(await f.due());
  assert.equal(await f.engine().pending(f.id), false);
  f.pr.feedback.push({ id: "2", text: "Try again" });
  await f.engine().runQueued(await f.due());
  await f.engine().runQueued(await f.due());
  f.pr.feedback.push({ id: "3", text: "One more" });
  await f.engine().runQueued(await f.due());
  assert.equal(f.state.prompts.length, 2);
  assert.equal(f.state.tests, 2);
  assert.equal(f.state.pushes, 3);
  assert.equal(f.state.merges, 0);
  assert.equal((await f.call("deliveryStatus")).auto, false);
});

for (const stopReason of ["max_tokens", "refusal", "cancelled"]) {
  test(`a repair ending in ${stopReason} cannot test or publish partial edits`, async t => {
    const f = await fixture(t);
    await f.publish(true);
    f.pr.feedback.push({ id: "failed", text: "Repair" });
    await f.engine().runQueued(await f.due());
    const { session: sessionId } = await f.db.one("SELECT session FROM machines WHERE id=?", f.id);
    const events = [
      { sessionId, payload: { type: "user_message", text: f.state.prompts[0] } },
      { sessionId, subagent: { id: "child" }, payload: { type: "turn_completed", status: "success" } },
      { sessionId, payload: { type: "turn_completed", status: "success", stopReason } },
    ];
    const replies = { list_session_index_items: [{ sessionId }], get_session_by_id: { sessionId, events },
      live_state: { asks: [], queued: [] } };
    t.mock.property(globalThis, "WebSocket", class {
      constructor() { queueMicrotask(() => this.onopen()); }
      close() {}
      send(raw) {
        const { cmd, id } = JSON.parse(raw);
        this.onmessage({ data: JSON.stringify(cmd ? { id, ok: replies[cmd] } : { v: 1 }) });
      }
    });
    f.state.repairStop = stopReason;
    await f.engine().runQueued(await f.due());
    assert.equal(f.state.tests, 0);
    assert.equal(f.state.pushes, 1);
    const status = await f.call("deliveryStatus");
    assert.equal(status.auto, false);
    assert.match(status.activity.at(-1), /Follow-up interrupted/);
  });
}

test("losing the last fleet slot before reservation defers the fix without spending a round", async t => {
  const f = await fixture(t);
  await f.publish(true);
  await f.stop();
  f.pr.feedback.push({ id: "failed", text: "Fix the failing test." });
  f.state.full = true;
  await f.engine().runQueued(await f.due());
  const waiting = await f.call("deliveryStatus");
  assert.equal(waiting.hold, false);
  assert.equal(waiting.auto, true);
  assert.equal(waiting.rounds, 0);
  assert.equal(f.state.resumes, 0);
  f.state.full = false;
  await f.engine().runQueued(await f.due());
  assert.equal(f.state.resumes, 1);
  assert.equal(f.state.prompts.length, 1);
});

test("sharing at the send boundary pauses follow-up, and manual resume cannot restore it", async t => {
  const f = await fixture(t);
  await f.publish(true);
  f.pr.feedback.push({ id: "review", text: "Fix" });
  f.state.beforeSend = () => { f.state.shared = true; };
  await f.engine().runQueued(await f.due());
  assert.equal(f.state.prompts.length, 0);
  await assert.rejects(f.call("deliveryStatus"), { status: 403 });
  f.state.shared = false;
  assert.equal((await f.call("deliveryStatus")).hold, true);
  assert.equal((await f.call("deliveryHold", { hold: false })).auto, false);
  assert.equal(f.state.pushes, 1);
});

test("a handoff pause fences old work even if teammate access is later removed", async t => {
  const f = await fixture(t);
  await f.publish(true);
  f.pr.feedback.push({ id: "comment", text: "Try a different solution." });
  const ref = await f.due();
  await f.db.run("UPDATE task_delivery SET held=1,revision=revision+1 WHERE machine=?", f.id);
  assert.equal((await f.call("deliveryStatus")).hold, true);
  assert.equal((await f.call("deliveryHold", { hold: false })).auto, false);
  await f.engine().runQueued(ref);
  await f.engine().runQueued(await f.due());
  assert.equal(f.state.prompts.length, 0);
});
