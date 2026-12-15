import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import pg from "pg";
import { service } from "./service.mjs";
import { now, secret } from "./store.mjs";
import { sizes } from "./plans.mjs";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const reader = { title: "Inspect totals", mode: "reader", prompt: "Check rounding in checkout.", paths: ["src/checkout.js"] };
const writer = { title: "Fix totals", mode: "writer", prompt: "Patch the rounding bug.", dependsOn: [1] };
const readerModel = "claude-sonnet-4-5";
const finding = "The discount is rounded twice.";
const question = "Keep the line item precision?";
const answer = "Yes, round only the final total.";
const report = "Removed the first rounding step.";

async function setup(t, kind = "task", mode = {}) {
  let databaseUrl, drop, app, workspace;
  const dir = await mkdtemp(join(tmpdir(), "carbon-crew-"));
  t.after(async () => {
    try { await app?.close(); }
    finally { await drop?.(); await rm(dir, { recursive: true, force: true }); }
  });
  const host = process.env.CARBON_TEST_PG_SOCKET;
  if (host) {
    assert(host.startsWith("/"));
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const db = "crew_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + db);
    databaseUrl = "postgres:///" + db + "?host=" + encodeURIComponent(host);
    drop = async () => {
      try { await admin.query("DROP DATABASE " + db); }
      finally { await admin.end(); }
    };
  }
  const f = { starts: [], readers: [], turns: [] };
  const chats = new Map();
  function send(id, prompt) {
    const key = prompt.match(/\[Crew turn ([a-f0-9-]{36})\]$/)?.[1];
    assert(key, "Missing crew turn marker");
    const chat = chats.get(id);
    assert.equal(chat.working, false);
    chat.working = true;
    chat.messages.push({ role: "user", text: prompt });
    f.turns.push({ id, prompt, key });
  }
  function finish(id, result) {
    const { key } = f.turns.findLast(turn => turn.id === id);
    const chat = chats.get(id);
    assert.equal(chat.working, true);
    const text = JSON.stringify(result);
    chat.crew[key] = { status: "success", text };
    chat.messages.push({ role: "assistant", text });
    chat.working = false;
  }
  const driver = {
    setup: true, requiresModel: true, sizes, disabled: mode.disabled,
    async github() { throw new Error("Unexpected GitHub request"); },
    async start(m, repo, deadline, key, save) {
      if (!m.recoverCrew) assert(await key(), "Machine started without approved credentials");
      await save(m.provider ?? "bx_" + randomUUID());
      f.credential = key;
      const session = m.session ?? randomUUID();
      await m.beforeInitialSend?.(session);
      f.starts.push({ id: m.id, repo, branch: m.branch, creator: m.creator, audience: m.audience, harness: m.harness, provider: m.modelProvider });
      if (!chats.has(m.id)) {
        chats.set(m.id, { working: false, asks: [], messages: [], crew: {} });
        if (m.prompt?.includes("[Crew turn ")) send(m.id, m.prompt);
      }
      return session;
    },
    async chat(m, prompt) {
      if (!prompt && f.busyOnRead && --f.busyOnRead === 0) return { working: true };
      if (prompt) send(m.id, prompt);
      if (prompt && f.dropResponse) throw new Error("lost after sending");
      return structuredClone(chats.get(m.id));
    },
    async reader(m, { model, prompt, paths, previousDecisions }) {
      f.readers.push({ id: m.id, model, prompt, paths, previousDecisions });
      return f.read?.(m) ?? JSON.stringify({ report: finding });
    },
    async stop() {},
  };
  const options = { url: "http://127.0.0.1:4719", origins: ["tauri://localhost"],
    file: join(dir, "crew.sqlite"), databaseUrl, authSecret: secret(), driver,
    polar: mode.demo ? { demo() {} } : {}, previewCode: mode.previewCode };
  async function restart() {
    await app?.close();
    app = await service(options);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
  }
  await restart();
  function client() {
    let token;
    return async (action, data, status = 200) => {
      const response = await fetch(`http://127.0.0.1:${app.server.address().port}/${action}`, {
        method: "POST", body: JSON.stringify({ workspace, ...data }), headers: { "content-type": "application/json",
          origin: "tauri://localhost", ...(token && { authorization: "Bearer " + token }),
          ...(mode.previewCode && { "x-carbon-preview": mode.previewCode }) },
      });
      const body = await response.json();
      assert.equal(response.status, status, `${action}: ${response.status} ${body.message ?? ""}`);
      token ??= response.headers.get("set-auth-token");
      return body;
    };
  }
  async function signup(name) {
    const call = client();
    const { user } = await call("api/auth/sign-up/email", { name, email: `${name}@example.test`, password: secret() });
    return { call, id: user.id };
  }
  const { call, id: owner } = await signup("owner");
  workspace = (await call("workspace", { name: "Studio" })).id;
  await app.store.run("UPDATE workspaces SET plan='plus',period=?,expires=?", now(), now() + 86400);
  if (mode.demo || mode.previewCode) return { call, ...f };
  await call("connect", { provider: "github", key: secret() });
  await call("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
  const { id: project } = await call("project", { ...(mode.folder ? { name: "Folder" } : { repo: "owner/repo" }), audience: "workspace" });
  await call("projectSettings", { id: project, branch: "main" });
  const { id } = await call("create", { project, kind, name: "Investigate checkout", size: "small", audience: "workspace" });
  const { versions, delegation } = await call("overview");
  assert.equal(delegation, true);
  const consent = { size: "small", weight: 1, github: versions.github, model: versions.anthropic };
  const batch = { id, tasks: [reader, writer], readerModel, writerSize: "default", expectedSetup: 0, expectedBranch: "main",
    consent: { ...consent, writerWeight: 2 }, requestId: randomUUID() };
  const list = () => call("crewList", { id });
  const tick = () => app.crew.tick();
  async function until(matches) {
    let view = await list();
    for (let i = 0; i < 8 && !matches(view); i++) {
      await tick();
      view = await list();
    }
    assert(matches(view), `Unexpected crew state: ${JSON.stringify(view)}`);
    return view;
  }
  return Object.assign(f, { call, client, signup, owner, id, project, batch, consent, list, tick, until, finish,
    restart, store: () => app.store });
}

test("an Atom drafts without launching, then runs the edited batch once and shares reports only on request", async t => {
  const f = await setup(t, "atom");
  const { id, consent, call, batch } = f;
  const goal = "Explain the mismatch on invoices.";
  const plan = await call("crewPlan", { id, consent, goal, requestId: randomUUID() });
  assert(plan.owner && plan.busy);
  await f.until(v => v.plan?.state === "Running");
  assert(f.turns[0].prompt.includes(goal));
  f.finish(id, { tasks: [reader, writer] });
  const draft = await f.until(v => v.plan?.state === "Ready");
  assert.equal(draft.busy, false);
  assert.deepEqual(draft.tasks, []);
  assert.deepEqual(draft.plan.tasks.map(task => task.title), [reader.title, writer.title]);
  assert.deepEqual(draft.plan.tasks[1].dependsOn, [1]);
  assert.equal(f.readers.length, 0);
  assert.equal(f.starts.length, 1);
  const edit = "Fix only the invoice calculation.";
  batch.tasks = [draft.plan.tasks[0], { ...draft.plan.tasks[1], prompt: edit }];
  const [started, replay] = await Promise.all([call("crewStart", batch), call("crewStart", batch)]);
  assert.deepEqual(started.tasks.map(task => task.id), replay.tasks.map(task => task.id));
  assert.deepEqual(started.tasks.map(task => task.state), ["Queued", "Waiting"]);
  await call("crewStart", { ...batch, requestId: randomUUID() }, 409);
  const running = await f.until(v => v.tasks[1].state === "Running");
  assert.equal(running.tasks[0].state, "Completed");
  assert.equal(running.tasks[0].report, finding);
  assert.equal(f.readers.length, 1);
  assert.equal(f.readers[0].id, id);
  assert.equal(f.readers[0].model, readerModel);
  assert.deepEqual(f.readers[0].paths, reader.paths);
  assert(f.readers[0].prompt.includes(reader.prompt));
  const { machine, id: task } = running.tasks[1];
  assert.notEqual(machine, id);
  assert.deepEqual(f.starts[1], { id: machine, repo: "owner/repo", branch: "main", creator: f.owner, audience: "private",
    harness: "claude_code", provider: "anthropic" });
  assert(f.turns[1].prompt.includes(finding) && f.turns[1].prompt.includes(edit));
  assert.equal((await call("overview")).workspaces[0].reserved, 1800 * (1 + 2));
  assert.deepEqual((await call("usage")).map(r => [r.kind, r.weight]).sort(), [["atom", 1], ["task", 2]]);
  f.finish(machine, { decision: question });
  const pending = await f.until(v => v.tasks[1].state === "Decision");
  assert(pending.busy);
  assert.equal(pending.tasks[1].question, question);
  assert.equal(pending.writerWeight, 2);
  const { decisionId } = pending.tasks[1];
  assert(decisionId);
  await call("crewReport", { id, consent, requestId: randomUUID() }, 409);
  const reply = { id, task, decisionId, answer, consent: { ...consent, writerWeight: pending.writerWeight }, requestId: randomUUID() };
  await call("crewAnswer", reply);
  await call("crewAnswer", reply);
  await f.until(v => v.tasks[1].state === "Running");
  assert(f.turns[2].prompt.includes(answer));
  f.finish(machine, { decision: "Update the test fixture too?" });
  const next = await f.until(v => v.tasks[1].state === "Decision");
  assert.notEqual(next.tasks[1].decisionId, decisionId);
  await call("crewAnswer", { ...reply, requestId: randomUUID() }, 409);
  await call("crewAnswer", { ...reply, requestId: randomUUID(), decisionId: next.tasks[1].decisionId, answer: "Update the fixture." });
  await f.until(v => v.tasks[1].state === "Running");
  assert(f.turns[3].prompt.includes("Update the fixture."));
  f.finish(machine, { report });
  const done = await f.until(v => v.tasks[1].state === "Completed");
  assert.equal(done.tasks[1].report, report);
  assert.equal(done.busy, false);
  await f.tick();
  assert.deepEqual(f.turns.map(turn => turn.id), [id, machine, machine, machine]);
  const share = { id, consent, taskIds: done.tasks.map(task => task.id), requestId: randomUUID() };
  await call("crewReport", { ...share, taskIds: [randomUUID()] }, 409);
  await call("crewReport", share);
  f.busyOnRead = 2;
  await f.tick();
  assert.equal((await f.list()).report.state, "Queued");
  assert.equal(f.turns.length, 4);
  await f.until(v => v.report?.state === "Running");
  f.finish(id, { report: "Received" });
  await f.until(v => v.report?.state === "Sent" && !v.busy);
  assert.deepEqual(f.turns.map(turn => turn.id), [id, machine, machine, machine, id]);
  assert(f.turns[4].prompt.includes(finding) && f.turns[4].prompt.includes(report));
});

test("both project and parent access are required, and sharing never grants crew controls or private child details", async t => {
  const f = await setup(t);
  const { call, id, project, batch } = f;
  const { call: guest } = await f.signup("guest");
  await guest("join", await call("invite"));
  await guest("crewStart", batch, 403);
  await call("crewStart", batch);
  const running = await f.until(v => v.tasks[1].state === "Running");
  const { machine, id: task } = running.tasks[1];
  f.finish(machine, { decision: question });
  const pending = await f.until(v => v.tasks[1].state === "Decision");
  const { decisionId } = pending.tasks[1];
  assert(decisionId);
  const shared = await guest("crewList", { id });
  assert.equal(shared.owner, false);
  assert.equal(shared.tasks[1].decisionId, undefined);
  for (const field of ["readerModel", "writerSize", "writerWeight"]) {
    assert.equal(running[field], batch[field] ?? batch.consent[field]);
    assert.equal(shared[field], undefined);
  }
  assert.deepEqual(shared.tasks.map(item => [item.title, item.mode, item.state, item.dependsOn ?? []]),
    [[reader.title, "reader", "Completed", []], [writer.title, "writer", "Decision", [1]]]);
  for (const value of [reader.prompt, ...reader.paths, writer.prompt, machine, question, finding])
    assert(!JSON.stringify(shared).includes(value), "Private crew data escaped into the response");
  await guest("read", { id: machine }, 403);
  await guest("crewAnswer", { id, task, decisionId, answer, consent: batch.consent, requestId: randomUUID() }, 403);
  await guest("crewCancel", { id, task, decisionId }, 403);
  const cancelled = await call("crewCancel", { id, task, decisionId });
  assert.equal(cancelled.tasks[1].state, "Cancelled");
  for (const resource of [id, project]) {
    await call("share", { id: resource, audience: "private", users: [] });
    await guest("crewList", { id }, 403);
    await call("share", { id: resource, audience: "workspace", users: [] });
    assert.equal((await guest("crewList", { id })).owner, false);
  }
});

test("approval binds the current connections, machine rates, project setup and branch before any dispatch", async t => {
  const f = await setup(t);
  const { call, batch } = f;
  await f.client()("crewStart", batch, 401);
  const reject = (changes, status = 409) => call("crewStart", { ...batch, requestId: randomUUID(), ...changes }, status);
  for (const change of [{ weight: 2 }, { writerWeight: 1 }, { github: randomUUID() }, { model: randomUUID() }])
    await reject({ consent: { ...batch.consent, ...change } });
  await reject({ expectedSetup: 1 });
  await reject({ expectedBranch: "outdated" });
  await reject({ tasks: [{ ...reader, dependsOn: [1] }] }, 400);
  await reject({ tasks: [{ ...reader, paths: [] }] }, 400);
  await reject({ readerModel: undefined }, 400);
  await call("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
  await reject({});
  await f.tick();
  assert.deepEqual((await f.list()).tasks, []);
  assert.equal(f.starts.length, 1);
  assert.equal(f.readers.length, 0);
});

test("queued readers wait for a manual resume and never reserve a second machine", async t => {
  const f = await setup(t);
  const { id, call, consent } = f;
  await call("crewStart", { id, consent, requestId: randomUUID(), tasks: [reader], readerModel });
  await call("stop", { id });
  await f.tick();
  assert.equal((await f.list()).tasks[0].state, "Queued");
  assert.equal(f.starts.length, 1);
  assert.equal(f.readers.length, 0);
  await call("resume", { id });
  await f.until(v => v.tasks[0].state === "Completed");
  assert.deepEqual(f.starts.map(m => m.id), [id, id]);
  assert.equal(f.readers.length, 1);
  assert.deepEqual((await call("usage")).map(r => r.weight), [1, 1]);
});

test("a failed reader blocks its dependents but not independent work", async t => {
  const f = await setup(t);
  f.read = () => { throw new Error("do not expose this path"); };
  await f.call("crewStart", { ...f.batch, tasks: [reader, writer, { ...writer, dependsOn: [] }] });
  const done = await f.until(v => v.tasks[1].state === "Blocked" && v.tasks[2].state === "Running");
  assert.equal(done.tasks[0].state, "Failed");
  assert(!JSON.stringify(done).includes("do not expose this path"));
  assert.equal(f.starts.length, 2);
  await f.call("share", { id: done.tasks[2].machine, audience: "workspace", users: [] }, 409);
});

test("reader questions survive a worker restart and a duplicate answer does not repeat the call", async t => {
  const f = await setup(t);
  f.read = () => JSON.stringify({ decision: question });
  await f.call("crewStart", { ...f.batch, tasks: [reader] });
  const pending = await f.until(v => v.tasks[0].state === "Decision");
  const task = pending.tasks[0];
  const body = { id: f.id, task: task.id, decisionId: task.decisionId, consent: f.consent, requestId: randomUUID(), answer };
  const storage = await f.store().all("SELECT * FROM crew_items");
  assert(!JSON.stringify(storage).includes(question));
  await f.restart();
  assert.equal((await f.list()).tasks[0].question, question);
  await f.call("crewAnswer", body);
  await f.call("crewAnswer", body);
  await f.call("crewAnswer", { ...body, answer: "Changed" }, 409);
  f.read = () => JSON.stringify({ decision: "Which precision?" });
  await f.call("resume", { id: f.id });
  await Promise.all([f.tick(), f.tick()]);
  const next = (await f.list()).tasks[0];
  assert.equal(next.state, "Decision");
  assert.equal(f.readers.length, 2);
  assert(f.readers[1].prompt.includes(answer));
  f.read = () => JSON.stringify({ report });
  await f.call("crewAnswer", { ...body, decisionId: next.decisionId, requestId: randomUUID(), answer: "Two decimals." });
  await f.tick();
  assert.equal((await f.list()).tasks[0].report, report);
  assert.deepEqual(f.readers[2].previousDecisions, [{ question, answer }]);
  assert(f.readers[2].prompt.includes("Two decimals."));
});

test("the writer waits across sleep and never repeats an unacknowledged answer", async t => {
  const f = await setup(t);
  await f.call("crewStart", { ...f.batch, tasks: [{ ...writer, dependsOn: [] }] });
  const [task] = (await f.until(v => v.tasks[0].state === "Running")).tasks;
  f.finish(task.machine, { decision: question });
  const pending = await f.until(v => v.tasks[0].state === "Decision");
  await f.call("stop", { id: task.machine });
  f.dropResponse = true;
  await f.call("crewAnswer", { id: f.id, task: task.id, decisionId: pending.tasks[0].decisionId, answer,
    consent: f.batch.consent, requestId: randomUUID() });
  await f.tick();
  assert.equal(f.turns.length, 1);
  await f.call("resume", { id: task.machine });
  await f.tick();
  assert.equal(f.turns.length, 2);
  await f.restart();
  await f.call("resume", { id: task.machine });
  f.finish(task.machine, { report });
  const done = await f.until(v => v.tasks[0].state === "Completed");
  assert.equal(done.tasks[0].report, report);
  assert.equal(f.turns.length, 2);
});

test("stale account or branch approval never provisions an approved writer", async t => {
  const f = await setup(t);
  await f.call("crewStart", f.batch);
  await f.call("projectSettings", { id: f.project, branch: "new-base" });
  await f.tick();
  await f.tick();
  assert.equal(f.starts.length, 1);
  assert.equal(f.readers.length, 0);
  await f.call("crewStart", { ...f.batch, requestId: randomUUID(), expectedBranch: "new-base" });
  await f.call("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
  await f.tick();
  await f.tick();
  assert.equal(f.starts.length, 1);
  assert.equal(f.readers.length, 0);
});

test("restoring a project grant or membership cannot revive queued spend", async t => {
  const f = await setup(t);
  const { call: member, id: user } = await f.signup("member");
  await member("join", await f.call("invite"));
  await member("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
  const { id } = await member("create", { project: f.project, kind: "task", name: "Parent", size: "small", audience: "private" });
  const { versions } = await member("overview");
  const batch = { ...f.batch, id, tasks: [{ ...writer, dependsOn: [] }],
    consent: { ...f.batch.consent, model: versions.anthropic, github: versions.github } };
  await member("crewStart", batch);
  await f.call("share", { id: f.project, audience: "private", users: [] });
  await member("crewList", { id }, 403);
  await f.call("share", { id: f.project, audience: "workspace", users: [] });
  await f.tick();
  assert.equal((await member("crewList", { id })).tasks[0].state, "Cancelled");
  await member("resume", { id });
  await member("crewStart", { ...batch, requestId: randomUUID() });
  await f.call("remove", { member: user });
  await member("join", await f.call("invite"));
  await f.tick();
  assert.equal((await member("crewList", { id })).tasks[0].state, "Cancelled");
  assert.equal(f.starts.length, 3);
  assert.equal(f.turns.length, 0);
});

test("a new or replaced folder upload requires new writer approval", async t => {
  const f = await setup(t, "task", { folder: true });
  const upload = () => f.call("projectFiles", { project: f.project, confirm: true, files: [{ path: "index.js", content: "YQ==" }] });
  const start = { ...f.batch, tasks: [{ ...writer, dependsOn: [] }] };
  await f.call("crewStart", start);
  await upload();
  await f.tick();
  assert.equal((await f.list()).tasks[0].state, "Failed");
  const expectedCopy = (await f.call("overview")).workspaces[0].projects[0].copyVersion;
  assert(expectedCopy);
  await f.call("crewStart", { ...start, expectedCopy, requestId: randomUUID() });
  await upload();
  await f.tick();
  assert.equal((await f.list()).tasks[0].state, "Failed");
  assert.equal(f.starts.length, 1);
});

test("a running writer never borrows a newly connected model account", async t => {
  const f = await setup(t);
  await f.call("crewStart", { ...f.batch, tasks: [{ ...writer, dependsOn: [] }, writer] });
  const running = await f.until(v => v.tasks[0].state === "Running");
  assert(await f.credential());
  await f.call("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
  await f.tick();
  assert.equal((await f.list()).tasks[0].state, "Running");
  assert.equal(await f.credential(), null);
  await f.call("stop", { id: running.tasks[0].machine });
  await f.call("resume", { id: running.tasks[0].machine });
  assert.equal(await f.credential(), null);
  f.finish(running.tasks[0].machine, { report });
  await f.until(v => v.tasks[1].state === "Blocked");
  assert.equal(new Set(f.starts.map(row => row.id)).size, 2);
});

test("a restart never repeats an uncertain start or a journalled send", async t => {
  const f = await setup(t);
  const batch = { ...f.batch, tasks: [{ ...writer, dependsOn: [] }] };
  const before = await f.call("crewStart", batch);
  await f.store().run("UPDATE crew_items SET state='Starting' WHERE id=?", before.tasks[0].id);
  await f.restart();
  await f.tick();
  assert.equal((await f.list()).tasks[0].state, "Interrupted");
  assert.equal(f.starts.length, 1);
  await f.call("resume", { id: f.id });
  await f.call("crewStart", { ...batch, requestId: randomUUID() });
  const [task] = (await f.until(v => v.tasks[0].state === "Running")).tasks;
  await f.store().run("UPDATE crew_items SET state='Sending' WHERE id=?", task.id);
  await f.restart();
  await f.call("resume", { id: task.machine });
  f.finish(task.machine, { report });
  await f.until(v => v.tasks[0].state === "Completed");
  assert.equal(f.turns.length, 1);
  assert.equal(new Set(f.starts.map(row => row.id)).size, 2);
});

test("a reservation rollback leaves no child link or charge", async t => {
  const f = await setup(t);
  await f.call("crewStart", { ...f.batch, tasks: [{ ...writer, dependsOn: [] }] });
  await f.store().run("UPDATE workspaces SET expires=?", now() + 30);
  const failed = await f.until(v => v.tasks[0].state === "Failed");
  assert.equal(failed.tasks[0].machine, null);
  assert.equal(f.starts.length, 1);
  assert.equal((await f.call("usage")).length, 1);
});

test("deleting the parent drops waiting work and private data", async t => {
  const f = await setup(t);
  await f.call("crewStart", f.batch);
  await f.call("delete", { id: f.id });
  await f.tick();
  assert.equal(f.starts.length, 1);
  assert.equal(f.readers.length, 0);
  for (const table of ["crew_items", "crew_requests"]) {
    assert.equal((await f.store().all(`SELECT 1 FROM ${table} WHERE parent=?`, f.id)).length, 0);
  }
});

test("private reports with possible credentials cannot reach dependencies or the parent", async t => {
  const f = await setup(t);
  f.read = () => JSON.stringify({ report: "Authorization: Bearer " + secret() });
  await f.call("crewStart", f.batch);
  const result = await f.until(v => v.tasks[1].state === "Blocked");
  assert.equal(result.tasks[0].state, "Failed");
  assert(!JSON.stringify(result).includes("Authorization"));
  await f.call("crewReport", { id: f.id, taskIds: result.tasks.map(j => j.id), consent: f.consent, requestId: randomUUID() }, 409);
  assert.equal(f.turns.length, 0);
});

test("the preview and demo cannot direct a crew", async t => {
  for (const mode of [{ demo: true }, { disabled: true, previewCode: secret() }]) {
    const f = await setup(t, "task", mode);
    assert.equal((await f.call("overview")).delegation, false);
    await f.call("crewStart", { id: randomUUID() }, 403);
    assert.equal(f.starts.length, 0);
  }
});
