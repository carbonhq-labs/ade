import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import test from "node:test";
import pg from "pg";
import { hostedFixture } from "./fixture-hosted.mjs";
import { deployment } from "./splitDeployment.mjs";
import { now, secret } from "./store.mjs";

const options = { skip: !process.env.CARBON_TEST_PG_SOCKET };

test("hosted v5 upgrades offline with separate worker and ingress privileges", options, async t => {
  const f = await hostedFixture({ workflows: true, upgrade: true, mail() {} });
  t.after(f.close);
  assert.equal((await f.owner.stats()).version, 6);
  await assert.rejects(deployment({ ...f.apiConfig, workflows: false }), /privileges|mismatch/);
  for (const [role, sql] of [
    ["api", "UPDATE schedules SET state='Active'"],
    ["api", "SELECT prompt FROM schedules"],
    ["api", "SELECT * FROM review_findings"],
    ["api", "UPDATE dispatch_jobs SET state='claimed'"],
    ["api", "SELECT ciphertext FROM provider_connections"],
    ["setup", "SELECT * FROM workflow_results"],
    ["worker", "UPDATE workspaces SET plan='max'"],
  ]) {
    const client = new pg.Client({ connectionString: f.db(role) });
    await client.connect();
    try { await assert.rejects(client.query(sql), { code: "42501" }); }
    finally { await client.end(); }
  }
});

async function fixture(t) {
  let code, session;
  const f = await hostedFixture({ workflows: true, mail: message => { code = message.code; } });
  t.after(f.close);
  const { store } = f.owner;
  async function post(path, body, status = 200, token = session) {
    const response = await fetch((path === "provision" ? f.setup : f.api) + "/" + path, {
      method: "POST", headers: { "content-type": "application/json", origin: "tauri://localhost",
        ...token && { authorization: "Bearer " + token } }, body: JSON.stringify(body) });
    if (path === "api/auth/sign-in/email") session = response.headers.get("set-auth-token");
    const data = await response.json();
    assert.equal(response.status, status, `${path}: ${response.status} ${data.message ?? ""}`);
    return data;
  }
  const login = { email: "owner@example.test", password: secret() };
  await post("onboarding/start", { email: login.email });
  await post("onboarding/finish", { ...login, code, name: "Sam" });
  await post("api/auth/sign-in/email", login);
  const { id: workspace } = await post("onboarding/workspace", { name: "Studio" });
  const command = (action, data) => ({ workspace, requestId: randomUUID(), action, data });
  const submit = (body, status = 202) => post("workflows/submit", body, status);
  const receipt = ({ requestId }, status = 200) => post("workflows/receipt", { workspace, requestId }, status);
  await submit(command("scheduleList", {}), 402);
  const { url } = await post("checkout", { workspace, plan: "plus" });
  assert.equal((await fetch(f.billing + new URL(url).pathname, { redirect: "manual" })).status, 303);
  const webhook = event => fetch(f.billing + "/polar", { method: "POST", ...event });
  assert.equal((await webhook(f.polar.pay(workspace))).status, 204);
  const { ticket } = await post("onboarding/setup", { workspace });
  const { id: project } = await post("provision", { repo: "studio/demo", github: secret(), anthropic: "sk-ant-api-" + secret(),
    initialize: "pnpm install", variables: { EXAMPLE: secret() } }, 200, ticket);
  const overview = await post("overview", {});
  assert.equal(overview.workflows, true);
  const consent = { size: "small", weight: 1, model: overview.versions.anthropic, github: overview.versions.github };
  const policy = { project, harness: "claude_code", provider: "anthropic", expectedSetup: 0, cap: 4, consent };
  const schedule = { ...policy, expectedBranch: "main", size: "small", name: "Check tests", prompt: "Run the test suite",
    trigger: { type: "manual" } };
  const desktop = { workspace, project, size: "small", consent: { ...consent, setup: 0, copy: null, branch: "main" } };
  async function run(action, data, status = 200) {
    const body = command(action, data);
    const queued = await submit(body);
    assert.equal(queued.state, "queued");
    assert.equal((await submit(body)).id, queued.id);
    await f.worker.drain();
    const response = await receipt(body);
    assert.equal(response.status, status, `${action}: ${response.state} ${response.status}`);
    return response.result;
  }
  return { f, store, workspace, project, post, submit, command, receipt, run, policy, schedule, desktop, webhook, login };
}

test("private Atoms and their messages are session-bound queued work, including after a worker restart", options, async t => {
  const { f, post, desktop, store } = await fixture(t);
  const atom = { ...desktop, kind: "atom", requestId: randomUUID(), prompt: "Release lead" };
  await post("desktop/create", atom, 202);
  assert.equal(f.launches.length, 0);
  await f.worker.drain();
  const { taskId: id, status } = await post("desktop/receipt", { ...desktop, requestId: atom.requestId });
  assert.equal(status, 201);
  assert.equal((await post("desktop/create", atom)).taskId, id);
  assert.equal((await store.one("SELECT kind FROM machines WHERE id=?", id)).kind, "atom");
  const reply = { ...desktop, id, requestId: randomUUID(), prompt: "Inspect the release" };
  await post("desktop/reply", reply, 202);
  await f.restart();
  await f.worker.drain();
  assert.equal((await post("desktop/receipt", { ...desktop, requestId: reply.requestId })).state, "succeeded");
  assert.equal((await post("desktop/reply", reply)).taskId, id);
  const chat = await post("desktop/read", { ...desktop, id });
  assert.equal(chat.messages.filter(m => m.role === "user" && m.text.includes(reply.prompt)).length, 1);
  assert.equal(f.launches.length, 1);
});

test("signing out during Atom setup blocks the first model call and returns the reservation", options, async t => {
  const { f, desktop, post, store } = await fixture(t);
  const { initialize } = f.transport.api;
  let checked = false;
  f.transport.api.initialize = async (...args) => {
    await post("api/auth/sign-out", {});
    const machine = args[1];
    const before = machine.beforeInitialSend;
    machine.beforeInitialSend = () => { checked = true; return before(); };
    return initialize(...args);
  };
  await post("desktop/create", { ...desktop, kind: "atom", requestId: randomUUID(), prompt: "Release" }, 202);
  await f.worker.drain();
  assert(checked);
  assert.equal((await store.one("SELECT status FROM dispatch_jobs")).status, 403);
  assert.equal((await store.one("SELECT state FROM machines")).state, "deleted");
  assert((await store.one('SELECT "end" AS until FROM usage')).until <= now());
});

test("automation events use a worker claim, suppress duplicate delivery and respect pause", options, async t => {
  const { f, run, schedule, store, submit, command, post, desktop } = await fixture(t);
  const { id, signingSecret, endpoint } = await run("scheduleCreate", { ...schedule, trigger: { type: "webhook" } });
  const body = JSON.stringify({ text: "Private delivery" }), timestamp = String(now()), delivery = randomUUID();
  const signature = createHmac("sha256", signingSecret).update(`${timestamp}.${delivery}.${body}`).digest("hex");
  const send = sig => fetch(f.api + new URL(endpoint).pathname, { method: "POST", body, headers: {
    "x-carbon-timestamp": timestamp, "x-carbon-delivery": delivery, "x-carbon-signature": `sha256=${sig}` } });
  assert.equal((await send("bad")).status, 401);
  assert.equal((await (await send(signature)).json()).status, "accepted");
  assert.equal((await (await send(signature)).json()).status, "duplicate");
  await f.worker.maintain();
  assert.equal(f.launches.length, 0);
  const job = await store.one("SELECT * FROM dispatch_jobs WHERE action='automation'");
  assert.equal(job.state, "queued");
  assert(!job.payload.includes(body));
  await f.restart();
  await f.worker.maintain();
  await f.worker.drain();
  assert.equal(f.launches.length, 1);
  for (let n = 0; n < 30; n++) {
    await f.worker.maintain();
    if ((await store.one("SELECT finished FROM schedule_runs")).finished) break;
    await wait(100);
  }
  const [item] = await run("scheduleList", {});
  assert.equal(item.history[0].state, "Completed");
  assert.equal(item.history.length, 1);
  const task = await store.one("SELECT id,name,state FROM machines WHERE kind='task'");
  assert.equal(task.state, "stopped");
  assert.equal(task.name, schedule.name);
  assert((await store.one('SELECT "end" AS until FROM usage WHERE machine=?', task.id)).until <= now());
  const chat = await post("desktop/read", { ...desktop, id: task.id });
  assert(chat.messages.some(m => m.role === "assistant"));
  await run("scheduleRun", { id });
  await submit(command("schedulePause", { id }));
  await f.worker.maintain();
  await f.worker.drain();
  await f.worker.drain();
  assert.equal(f.launches.length, 1);
  assert.equal((await run("scheduleList", {}))[0].state, "Paused");
});

test("a private review round queues an exact checkout without publishing or copying personal setup", options, async t => {
  const { f, run, project, policy, store } = await fixture(t);
  await run("reviewSettings", { ...policy, enabled: true, mode: "manual", publish: true }, 400);
  await run("reviewSettings", { ...policy, enabled: true, mode: "manual" });
  const settings = await run("reviewSettings", { project, run: 1 });
  assert.equal(settings.history[0].state, "Queued");
  await f.worker.maintain();
  await f.worker.maintain();
  assert.equal(f.launches.length, 0);
  assert.equal((await store.all("SELECT id FROM dispatch_jobs WHERE action='review'")).length, 1);
  await f.restart();
  await f.worker.drain();
  assert.equal(f.launches.length, 1);
  assert.deepEqual(f.launches[0].variables, {});
  assert.equal(f.launches[0].setup, undefined);
  for (let n = 0; n < 30; n++) {
    await f.worker.maintain();
    if ((await store.one("SELECT state FROM review_rounds")).state !== "Reviewing") break;
    await wait(100);
  }
  const result = await run("reviewSettings", { project });
  assert.equal(result.history[0].state, "Completed");
  assert.equal(result.history[0].sha, "b".repeat(40));
  assert.equal(result.findings[0].posted, false);
  assert.equal(result.findings[0].path, "demo.js");
  assert(f.github.length && f.github.every(method => method === "GET"));
  assert.equal((await store.one("SELECT state FROM machines WHERE kind='review'")).state, "deleted");
});

test("full workspaces defer new machines but can still run an interval on a live Atom and disable reviews", options, async t => {
  const { f, run, schedule, project, policy, desktop, post, store } = await fixture(t);
  let atom;
  for (const prompt of ["Release", "Docs"]) {
    const requestId = randomUUID();
    await post("desktop/create", { ...desktop, requestId, prompt, kind: "atom" }, 202);
    await f.worker.drain();
    atom = (await post("desktop/receipt", { ...desktop, requestId })).taskId;
    assert(atom);
  }
  await run("reviewSettings", { ...policy, enabled: true, mode: "manual" });
  await run("reviewSettings", { project, run: 1 });
  await f.worker.maintain();
  await f.worker.drain();
  assert.equal((await store.one("SELECT state FROM dispatch_jobs WHERE action='review'")).state, "queued");
  const { id } = await run("scheduleCreate", { ...schedule, project: undefined, atom,
    trigger: { type: "interval" }, interval: 900 });
  await store.run("UPDATE schedules SET due=0 WHERE id=?", id);
  await f.worker.maintain();
  await f.worker.drain();
  const event = await store.one("SELECT state,machine FROM schedule_runs WHERE schedule=?", id);
  assert.deepEqual(event, { state: "Running", machine: atom });
  await run("reviewSettings", { project, enabled: false });
  assert.equal((await store.all("SELECT * FROM usage")).length, 2);
  assert.equal(f.launches.length, 2);
  await f.restart();
  await f.worker.drain();
  assert.equal((await store.one("SELECT state FROM review_rounds")).state, "Cancelled");
  assert.equal(f.launches.length, 2);
});

test("workflow receipts bind the session and pending work cannot outlive access", options, async t => {
  const { f, workspace, submit, command, receipt, schedule, post, login, webhook, store } = await fixture(t);
  const create = command("scheduleCreate", schedule);
  const queued = await submit(create);
  await submit({ ...create, action: "scheduleList" }, 409);
  await post("api/auth/sign-out", {});
  await post("api/auth/sign-in/email", login);
  await receipt(create, 404);
  await f.worker.drain();
  assert.equal((await store.one("SELECT status FROM dispatch_jobs WHERE id=?", queued.id)).status, 403);
  const second = command("scheduleCreate", schedule);
  await submit(second);
  f.polar.customers.get(workspace).active_subscriptions = [];
  await webhook(f.polar.signed(workspace));
  await f.worker.drain();
  await receipt(second, 402);
  assert.equal((await store.all("SELECT id FROM schedules")).length, 0);
  assert.equal(f.launches.length, 0);
});
