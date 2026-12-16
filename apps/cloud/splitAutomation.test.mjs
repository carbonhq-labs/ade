import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import test from "node:test";
import { automations } from "./automations.mjs";
import { connections } from "./connections.mjs";
import { prepareTasks } from "./fixture-desktop.mjs";
import { recipeSchema } from "./recipes.mjs";
import { now, open, secret } from "./store.mjs";

async function setup(t) {
  const store = open(":memory:");
  t.after(store.close);
  await store.exec(`CREATE TABLE "user"(id TEXT PRIMARY KEY,name TEXT);
    INSERT INTO "user" VALUES('owner','Owner'),('other','Other');`);
  await store.initialize();
  await store.exec(recipeSchema);
  const user = { id: "owner" };
  const { id: workspace } = await store.create("Studio", user.id);
  await store.run("UPDATE workspaces SET plan='plus',period=?,expires=?", now(), now() + 86400);
  const w = await store.access(workspace, user.id);
  const encryptionSecret = secret();
  await prepareTasks({ store, encryptionSecret });
  await store.run("UPDATE projects SET repo='studio/demo'");
  await store.run("UPDATE project_details SET branch='main'");
  const { id: project } = await store.one("SELECT id FROM projects");
  const atom = randomUUID();
  await store.run(`INSERT INTO machines(id,workspace,creator,name,project,audience,kind,size,weight,state,created)
    VALUES(?,?,'owner','Inbox',?,'private','atom','small',1,'running',?)`, atom, workspace, project, now());
  const models = await connections(store, encryptionSecret);
  await models.save(user.id, "github", secret());
  const versions = await models.versions(user.id);
  const consent = { size: "small", weight: 1, model: versions.anthropic, github: versions.github };
  const catalog = { privateWorkflows: true, compute: true, automationEvents: true, agents: { claude_code: ["anthropic"] } };
  const entries = [], sent = [];
  const fleet = {
    async backgroundTask(w, user, data, check) {
      const id = randomUUID();
      await check(id);
      await check();
      sent.push(data);
      return { id };
    },
    async act() { return { working: this.busy }; },
    async automationSend(w, user, data, check) { await check(); sent.push(data); },
  };
  const options = { authSecret: secret(), url: "https://hosted.example.test", models };
  const worker = await automations(store, fleet, catalog, { ...options, enqueue: entry => entries.push(entry) });
  store.initializeSchema = false;
  const dispatch = (action, data) => worker.dispatch(action, w, user, data);
  const create = overrides => dispatch("scheduleCreate", {
    name: "Report", prompt: "Summarize", project, expectedSetup: 0, expectedBranch: "main",
    size: "small", harness: "claude_code", provider: "anthropic", consent, requestId: randomUUID(),
    trigger: { type: "manual" }, concurrency: "queue", cap: 1, ...overrides,
  });
  const run = id => dispatch("scheduleRun", { id, requestId: randomUUID() });
  const job = async id => (await dispatch("scheduleList")).find(j => j.id === id);
  return { store, w, user, worker, fleet, catalog, options, consent, atom, entries, sent, create, dispatch, run, job };
}

test("private automations require one owned private destination and explicit trigger, setup, rate and connection pins", async t => {
  const { create, atom, consent, store, worker, w, options } = await setup(t);
  for (const invalid of [
    { runner: "other" }, { project: null }, { atom }, { trigger: undefined }, { consent: undefined },
    { expectedBranch: "changed" }, { expectedSetup: 1 }, { harness: "codex", provider: "openai" },
    ...["model", "github", "weight", "size"].map(key => ({ consent: { ...consent, [key]: "stale" } })),
  ]) await assert.rejects(create(invalid), error => [400,403,409].includes(error.status));
  await assert.rejects(worker.dispatch("scheduleList", w, { id: "other" }, {}), { status: 403 });
  await store.run("UPDATE projects SET audience='workspace'");
  await assert.rejects(create(), { status: 403 });
  await assert.rejects(create({ atom, project: null }), { status: 403 });
  await store.run("UPDATE projects SET audience='private'");
  await store.run("UPDATE machines SET audience='workspace'");
  await assert.rejects(create({ atom, project: null }), { status: 403 });
  await store.run("UPDATE machines SET audience='private',creator='other'");
  await assert.rejects(create({ atom, project: null }), { status: 403 });
  await store.run("UPDATE machines SET creator='owner',project=NULL");
  await assert.rejects(create({ atom, project: null }), { status: 403 });
  await options.models.remove("owner", "github");
  await assert.rejects(create({ consent: { ...consent, github: undefined } }), { status: 409 });
  assert.deepEqual(await store.all("SELECT id FROM schedules"), []);
});

test("only a matching ready dispatch can start or expire work, even across a duplicate claim or pause", async t => {
  const { worker, create, dispatch, entries, sent, store, w, job, options, catalog, fleet } = await setup(t);
  const { id: schedule } = await create();
  const { id } = await dispatch("scheduleRun", { id: schedule });
  const interval = await create({ trigger: { type: "interval" }, interval: 900 });
  await store.run("UPDATE schedules SET due=0 WHERE id=?", interval.id);
  const offline = await automations(store, fleet, catalog, options);
  await assert.rejects(offline.provision(), { status: 503 });
  await worker.provision();
  assert.equal(sent.length, 0);
  assert.equal(entries.length, 2);
  const [entry, other] = entries;
  assert.deepEqual(entry, { workspace: w.id, member: "owner", schedule, id, attempt: 0 });
  assert.equal(other.schedule, interval.id);
  for (const changes of [{ workspace: "elsewhere" }, { member: "other" }, { id: other.id },
    { schedule: other.schedule }, { attempt: 1 }, { attempt: undefined }]) {
    await worker.runQueued({ ...entry, ...changes });
    await worker.expireQueued({ ...entry, ...changes });
  }
  assert.equal((await job(schedule)).queued, 1);
  assert.equal(sent.length, 0);
  await worker.expireQueued(other);
  await worker.runQueued(other);
  assert.equal((await job(interval.id)).history[0].state, "Cancelled");
  await Promise.all([worker.runQueued(entry), worker.runQueued(entry)]);
  await dispatch("schedulePause", { id: schedule });
  await worker.expireQueued(entry);
  await worker.runQueued(entry);
  assert.equal((await job(schedule)).history[0].state, "Running");
  assert.equal(sent.length, 1);
  assert(sent[0].name.endsWith(`[Automation run ${id}]`));
});

test("ingress admits signed events with version reads alone; only the worker revokes changed access", async t => {
  const { worker, create, entries, sent, store, job, options, catalog } = await setup(t);
  const { id, signingSecret } = await create({ trigger: { type: "webhook" } });
  const api = await automations({
    ...store,
    run(sql, ...values) {
      assert.match(sql, /^INSERT INTO schedule_(runs|events)\(/);
      return store.run(sql, ...values);
    },
  }, null, { ...catalog, compute: false }, { ...options, ingressOnly: true, models: {
    async versions(owner) {
      const rows = await store.all("SELECT provider,nonce FROM provider_connections WHERE owner=?", owner);
      return Object.fromEntries(rows.map(r => [r.provider, Buffer.from(r.nonce).toString("hex")]));
    },
  } });
  assert.deepEqual(Object.keys(api), ["receive"]);
  const body = Buffer.from(JSON.stringify({ text: "private webhook text" }));
  const stamp = String(now());
  const post = delivery => api.receive(id, {
    "x-carbon-timestamp": stamp, "x-carbon-delivery": delivery, "x-carbon-signature": "sha256=" +
      createHmac("sha256", signingSecret).update(`${stamp}.${delivery}.`).update(body).digest("hex"),
  }, body);
  assert.equal((await post("first")).status, "accepted");
  assert.equal((await post("first")).status, "duplicate");
  assert.equal(entries.length, 0);
  await worker.provision();
  await options.models.save("owner", "github", secret());
  await assert.rejects(post("next"), { status: 404 });
  assert.equal((await store.one("SELECT state FROM schedules")).state, "Active");
  await worker.runQueued(entries[0]);
  assert.equal((await job(id)).state, "Paused");
  assert.equal((await job(id)).history[0].state, "Cancelled");
  assert.equal(sent.length, 0);
});

test("deferred automations do not monopolize the ready page", async t => {
  const { store, create, run, worker, entries } = await setup(t);
  const { id: workspace } = await store.create("Next", "other");
  for (let i = 0; i < 51; i++) {
    const { id } = await create();
    await run(id);
    if (i === 50) await store.run("UPDATE schedules SET workspace=? WHERE id=?", workspace, id);
  }
  await worker.provision();
  assert.equal(entries.length, 50);
  await worker.provision();
  assert.equal(entries[50].workspace, workspace);
  await worker.provision();
  assert.deepEqual(entries[51], entries[0]);
});

test("an occupied Atom advances the dispatch identity without spending the next run's retry budget", async t => {
  const { worker, create, run, entries, sent, store, job, atom, fleet } = await setup(t);
  const target = { atom, project: null, retries: 1 };
  const first = await create(target), next = await create(target);
  await run(first.id);
  await run(next.id);
  await worker.provision();
  await worker.runQueued(entries[0]);
  await worker.runQueued(entries[1]);
  assert.equal(sent.length, 1);
  await worker.provision();
  assert.equal(entries.length, 2);
  await store.run("UPDATE schedule_runs SET state='Completed',finished=? WHERE id=?", now(), entries[0].id);
  await worker.provision();
  assert.deepEqual(entries[2], { ...entries[1], attempt: 1 });
  await worker.expireQueued(entries[1]);
  await worker.runQueued(entries[1]);
  fleet.busy = true;
  await worker.runQueued(entries[2]);
  assert.equal((await job(next.id)).history[0].state, "Retrying");
  await store.run("UPDATE schedule_events SET ready=0");
  await worker.provision();
  assert.deepEqual(entries[3], { ...entries[1], attempt: 2 });
  await worker.runQueued(entries[3]);
  assert.equal((await job(next.id)).history[0].state, "Skipped");
  assert.equal(sent.length, 1);
});

test("takeover requeues preflight under a new attempt, never uncertain sends, and rechecks Atom setup", async t => {
  const { worker, create, run, entries, sent, store, job, atom } = await setup(t);
  const task = await create(), inbox = await create({ atom, project: null });
  await run(task.id);
  await run(inbox.id);
  await worker.provision();
  await store.run("UPDATE schedule_runs SET state='Sending' WHERE id=?", entries[0].id);
  await store.run("UPDATE schedule_runs SET state='Checking' WHERE id=?", entries[1].id);
  await store.run("UPDATE schedule_events SET attempt=1");
  await worker.recover();
  await worker.provision();
  assert.equal(entries.length, 3);
  assert.deepEqual(entries[2], { ...entries[1], attempt: 1 });
  assert.equal((await job(task.id)).history[0].state, "Interrupted");
  await store.run("UPDATE project_details SET branch='changed'");
  await worker.runQueued(entries[2]);
  assert.equal((await job(inbox.id)).state, "Paused");
  assert.equal(sent.length, 0);
});

test("a standalone database from before split workflows still inserts and retries without deferrals", async t => {
  const { store, options, catalog, fleet, w, user, atom, consent, sent } = await setup(t);
  await store.run("ALTER TABLE schedule_events DROP COLUMN deferrals");
  store.initializeSchema = true;
  const legacy = await automations(store, fleet, { ...catalog, privateWorkflows: false }, options);
  const { id } = await legacy.dispatch("scheduleCreate", w, user, {
    atom, consent, trigger: { type: "manual" }, name: "Report", prompt: "Summarize", retries: 1, cap: 1,
  });
  fleet.busy = true;
  await legacy.dispatch("scheduleRun", w, user, { id });
  assert.equal((await store.one("SELECT state FROM schedule_runs")).state, "Retrying");
  fleet.busy = false;
  await store.run("UPDATE schedule_events SET ready=0");
  await legacy.provision();
  assert.equal(sent.length, 1);
});
