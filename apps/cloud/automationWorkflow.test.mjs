import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { service } from "./service.mjs";
import { now, secret } from "./store.mjs";
import { sizes } from "./plans.mjs";

const origin = "http://127.0.0.1:4719";
const instructions = "Summarize the notification.";
const webhook = { type: "webhook", contains: "[deploy]" };
const hmac = (key, text) => createHmac("sha256", key).update(text).digest("hex");

async function setup(t, mode = {}) {
  let databaseUrl, drop, app, url, workspace;
  const host = process.env.CARBON_TEST_PG_SOCKET;
  const dir = await mkdtemp(join(tmpdir(), "carbon-automation-"));
  t.after(async () => {
    await app?.close();
    await drop?.();
    await rm(dir, { recursive: true, force: true });
  });
  if (host) {
    assert(host.startsWith("/"));
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const db = "automation_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + db);
    databaseUrl = "postgres:///" + db + "?host=" + encodeURIComponent(host);
    drop = async () => {
      try { await admin.query("DROP DATABASE " + db); }
      finally { await admin.end(); }
    };
  }
  const f = { starts: [], sent: [], working: true, sizes: structuredClone(sizes) };
  const driver = {
    setup: true, requiresModel: true, disabled: mode.disabled, sizes: f.sizes,
    async github() { throw new Error("Unexpected GitHub request"); },
    async start(m, repo, deadline, key, save) {
      await f.beforeAllocation?.(m);
      await save("bx_" + randomUUID());
      f.credential = key;
      await f.beforeSend?.(m);
      await m.beforeInitialSend?.("session");
      f.starts.push({ id: m.id, prompt: m.prompt, creator: m.creator, repo });
      return "session";
    },
    async chat(m, prompt) {
      if (prompt) f.sent.push(prompt);
      if (prompt && f.lostAck) throw new Error("Lost acknowledgement");
      const text = m.kind === "atom" ? f.sent.at(-1) : f.starts.find(s => s.id === m.id)?.prompt;
      const id = text?.match(/\[Automation run ([a-f0-9-]{36})\]$/)?.[1];
      return { working: f.working, outcomes: id && !f.working ? { [id]: "success" } : {} };
    },
    async stop() {},
  };
  const config = { url: origin, origins: ["tauri://localhost"], authSecret: secret(), driver, polar: mode.demo ? { demo() {} } : {},
    file: join(dir, "cloud.sqlite"), databaseUrl, previewCode: mode.previewCode };
  async function restart() {
    await app?.close();
    app = await service(config);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    url = "http://127.0.0.1:" + app.server.address().port;
  }
  await restart();
  async function signup(name) {
    let token;
    async function call(action, data, status = 200) {
      const response = await fetch(`${url}/${action}`, { method: "POST", body: JSON.stringify({ workspace, ...data }),
        headers: { "content-type": "application/json", origin: "tauri://localhost", ...(token && { authorization: "Bearer " + token }),
          ...(mode.previewCode && { "x-carbon-preview": mode.previewCode }) } });
      const body = await response.json();
      assert.equal(response.status, status, `${action}: ${response.status} ${body.message ?? ""}`);
      token ??= response.headers.get("set-auth-token");
      return body;
    }
    const { user } = await call("api/auth/sign-up/email", { name, email: `${name}@example.test`, password: secret() });
    return { id: user.id, call };
  }
  const owner = await signup("owner");
  const { call } = owner;
  workspace = (await call("workspace", { name: "Studio" })).id;
  await app.store.run("UPDATE workspaces SET plan='plus',period=?,expires=?", now(), now() + 86400);
  async function connect(account = owner) {
    await account.call("connect", { provider: "github", key: secret() });
    await account.call("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
    const { versions } = await account.call("overview");
    return { size: "small", weight: 1, model: versions.anthropic, github: versions.github };
  }
  const consent = await connect();
  const create = (options = {}, status) => call("scheduleCreate", {
    name: "Report", prompt: instructions, size: "small", harness: "claude_code", provider: "anthropic", interval: 900,
    trigger: webhook, cap: 5, concurrency: "queue", retries: 0, requestId: randomUUID(), consent, ...options,
  }, status);
  const job = async (id, account = owner) => (await account.call("scheduleList")).find(j => j.id === id);
  async function post(endpoint, body, headers, expected = 202) {
    const response = await fetch(url + new URL(endpoint).pathname, { method: "POST", body,
      headers: { "content-type": "application/json", ...headers } });
    if (expected === "invalid") assert(response.status >= 400 && response.status < 500, `Expected rejection, got ${response.status}`);
    else assert.equal(response.status, expected);
    return response.json();
  }
  const hook = ({ endpoint, signingSecret }, text, delivery = randomUUID(), expected, timestamp = now()) => {
    const body = JSON.stringify({ text }, null, 2);
    return post(endpoint, body, { "X-Carbon-Delivery": delivery, "X-Carbon-Timestamp": String(timestamp),
      "X-Carbon-Signature": "sha256=" + hmac(signingSecret, `${timestamp}.${delivery}.${body}`) }, expected);
  };
  return Object.assign(f, { restart, signup, call, connect, consent, create, job, post, hook,
    database: () => app.store, tick: () => app.scheduler.tick() });
}

function redacted(value, ...canaries) {
  const json = JSON.stringify(value);
  for (const canary of canaries) assert(!json.includes(canary), "Private automation data escaped into the response");
}

test("signed webhooks survive a restart, deduplicate concurrent deliveries and drain in order under the daily cap", async t => {
  const f = await setup(t);
  assert.equal((await f.call("overview")).automationEvents, true);
  const request = { cap: 2, requestId: randomUUID(), retries: 2 };
  const job = await f.create(request);
  assert.equal(job.endpoint, `${origin}/automation-events/${job.id}`);
  assert(job.signingSecret);
  const replay = await f.create(request);
  assert.equal(replay.id, job.id);
  assert.equal(replay.signingSecret, undefined);
  const text = "[deploy] private notification one";
  const second = "[deploy] private notification two";
  const delivery = randomUUID();
  await f.hook({ ...job, signingSecret: secret() }, text, delivery, "invalid");
  await f.hook(job, text, delivery, "invalid", now() - 360);
  assert.equal((await f.hook(job, "deploy without brackets")).status, "no-match");
  const send = () => f.hook(job, text, delivery);
  const responses = await Promise.all([send(), send()]);
  assert.deepEqual(responses.map(r => r.status).sort(), ["accepted", "duplicate"]);
  assert.equal(f.starts.length, 0);
  await f.restart();
  assert.equal((await send()).status, "duplicate");
  await Promise.all([f.tick(), f.tick()]);
  assert.equal(f.starts.length, 1);
  assert(f.starts[0].prompt.includes(instructions) && f.starts[0].prompt.includes(text));
  assert.equal((await f.hook(job, second)).status, "accepted");
  await f.tick();
  const running = await f.job(job.id);
  assert.equal(running.queued, 1);
  assert.equal(running.concurrency, "queue");
  assert.equal(running.retries, 2);
  assert.deepEqual(running.trigger, webhook);
  redacted(running, job.signingSecret, text, second);
  assert.equal(f.starts.length, 1);
  f.working = false;
  await f.tick();
  assert.equal(f.starts.length, 2);
  assert(f.starts[1].prompt.includes(second) && !f.starts[1].prompt.includes(text));
  await f.tick();
  assert.equal((await f.hook(job, "[deploy] over cap")).status, "skipped");
  await f.tick();
  const completed = await f.job(job.id);
  assert.equal(completed.queued, 0);
  assert.equal(completed.history.filter(r => r.state === "Completed" && r.finished && r.source === "webhook").length, 2);
  assert.equal(f.starts.length, 2);
  redacted(completed, job.signingSecret, text, second);
});

test("a delegated Slack trigger needs runner consent and filters signed messages by team, channel, user and text", async t => {
  const f = await setup(t);
  const runner = await f.signup("runner");
  await runner.call("join", await f.call("invite"));
  const consent = await f.connect(runner);
  const trigger = { type: "slack", team: "T01234567", channel: "C01234567", author: "U01234567", contains: "ping" };
  const slackSecret = randomBytes(16).toString("hex");
  const { id, endpoint } = await f.create({ runner: runner.id, consent: undefined, trigger, concurrency: "skip" });
  assert.equal(endpoint, undefined);
  assert.equal((await f.job(id)).state, "Pending");
  await f.call("scheduleEnable", { id, consent: f.consent, slackSecret }, 403);
  await runner.call("scheduleRun", { id, requestId: randomUUID() }, 409);
  const active = await runner.call("scheduleEnable", { id, consent, slackSecret });
  assert.equal(active.signingSecret, undefined);
  assert.equal((await f.job(id, runner)).endpoint, active.endpoint);
  await f.call("scheduleRun", { id, requestId: randomUUID() }, 403);
  const send = (payload, expected, key = slackSecret) => {
    const body = JSON.stringify(payload);
    const stamp = String(now());
    return f.post(active.endpoint, body, { "X-Slack-Request-Timestamp": stamp,
      "X-Slack-Signature": "v0=" + hmac(key, `v0:${stamp}:${body}`) }, expected);
  };
  const challenge = { type: "url_verification", challenge: randomUUID() };
  await send(challenge, "invalid", secret());
  assert.deepEqual(await send(challenge, 200), { challenge: challenge.challenge });
  const text = "ping private slack canary";
  const message = (event, team = trigger.team) => ({ type: "event_callback", team_id: team, api_app_id: "A01234567",
    event_id: "Ev" + randomBytes(8).toString("hex"), event: { type: "message", user: trigger.author, channel: trigger.channel, text, ...event } });
  for (const other of [message({}, "T01234568"), message({ channel: "C01234568" }), message({ user: "U01234568" }), message({ text: "hello" })])
    assert.equal((await send(other)).status, "no-match");
  const payload = message();
  assert.equal((await send(payload)).status, "accepted");
  assert.equal((await send(payload)).status, "duplicate");
  await f.tick();
  assert.equal(f.starts.length, 1);
  assert.equal(f.starts[0].creator, runner.id);
  assert(f.starts[0].prompt.includes(text));
  assert.equal((await send(message())).status, "skipped");
  f.working = false;
  await f.tick();
  assert.equal(f.starts.length, 1);
  const manual = await runner.call("scheduleRun", { id, requestId: randomUUID() });
  await f.tick();
  assert.equal(f.starts.length, 2);
  assert(f.starts[1].prompt.endsWith(`[Automation run ${manual.id}]`));
  redacted(f.starts[1].prompt, slackSecret, text);
  redacted(await f.call("scheduleList"), active.endpoint, slackSecret, text);
  redacted(await runner.call("scheduleList"), slackSecret, text);
});

test("GitHub deliveries are scoped to the configured issue and the current signing secret", async t => {
  const f = await setup(t);
  const trigger = { type: "github", repo: "owner/repo", event: "issues", action: "opened", label: "bug", author: "alice", contains: "report" };
  const { id: project } = await f.call("project", { repo: trigger.repo });
  const job = await f.create({ trigger, project, expectedSetup: 0 });
  const { id } = job;
  const text = "private github report";
  const issue = { number: 7, title: text, body: text, user: { login: "alice" }, labels: [{ name: "bug" }], state: "open",
    html_url: "https://github.com/owner/repo/issues/7" };
  const send = (job, changes = {}, status) => {
    const body = JSON.stringify({ action: "opened", sender: issue.user, repository: { full_name: trigger.repo }, issue, ...changes });
    return f.post(job.endpoint, body, { "X-GitHub-Event": "issues", "X-GitHub-Delivery": randomUUID(),
      "X-Hub-Signature-256": "sha256=" + hmac(job.signingSecret, body) }, status);
  };
  for (const changes of [{ repository: { full_name: "other/repo" } }, { action: "closed" }, { issue: { ...issue, labels: [] } },
    { sender: { login: "bob" }, issue: { ...issue, user: { login: "bob" } } }, { issue: { ...issue, title: "other", body: "other" } }])
    assert.equal((await send(job, changes)).status, "no-match");
  assert.equal((await send(job)).status, "accepted");
  await f.call("schedulePause", { id });
  await send(job, {}, 404);
  const rotated = await f.call("scheduleEnable", { id, consent: f.consent, expectedSetup: 0 });
  assert(rotated.signingSecret && rotated.signingSecret !== job.signingSecret);
  await send(job, {}, "invalid");
  await f.tick();
  assert.equal(f.starts.length, 0);
  assert.equal((await send(rotated)).status, "accepted");
  await f.tick();
  assert.equal(f.starts.length, 1);
  assert.equal(f.starts[0].repo, trigger.repo);
  assert(f.starts[0].prompt.includes(text));
  redacted(await f.call("scheduleList"), text, job.signingSecret, rotated.signingSecret);
});

test("stale rates and connection versions cannot authorize work, including already accepted deliveries", async t => {
  const f = await setup(t);
  for (const change of [{ weight: 4 }, { model: randomUUID() }, { github: randomUUID() }])
    await f.create({ consent: { ...f.consent, ...change } }, 409);
  const job = await f.create();
  assert.equal((await f.hook(job, "[deploy] revoked")).status, "accepted");
  await f.call("disconnect", { provider: "anthropic" });
  await f.tick();
  assert.equal((await f.job(job.id)).state, "Paused");
  await f.hook(job, "[deploy] paused", randomUUID(), 404);
  const consent = await f.connect();
  await f.call("scheduleEnable", { id: job.id, consent: f.consent }, 409);
  await f.call("scheduleEnable", { id: job.id, consent });
  await f.tick();
  assert.equal(f.starts.length, 0);
});

test("manual runs are idempotent and consent follows the Atom's own size and model provider", async t => {
  const f = await setup(t);
  await f.call("connect", { provider: "openai", key: secret() });
  const { versions } = await f.call("overview");
  const { id: atom } = await f.call("create", { kind: "atom", name: "Reader", size: "default", harness: "codex", modelProvider: "openai" });
  const spec = { atom, trigger: { type: "manual" } };
  await f.create(spec, 409);
  const { id, endpoint } = await f.create({ ...spec, consent: { ...f.consent, size: "default", weight: 2, model: versions.openai } });
  assert.equal(endpoint, undefined);
  f.working = false;
  const request = { id, requestId: randomUUID() };
  const run = () => f.call("scheduleRun", request);
  const [first, last] = await Promise.all([run(), run()]);
  assert(first.id && first.id === last.id);
  await f.tick();
  await f.tick();
  assert.equal(f.sent.length, 1);
  assert(f.sent[0].endsWith(`[Automation run ${first.id}]`));
  assert.deepEqual((await f.job(id)).history.map(r => r.id), [first.id]);
});

test("demo and preview services do not expose event ingestion", async t => {
  for (const mode of [{ demo: true }, { previewCode: secret(), disabled: true }]) {
    const f = await setup(t, mode);
    assert(!(await f.call("overview")).automationEvents);
    await f.hook({ endpoint: `${origin}/automation-events/${randomUUID()}`, signingSecret: secret() }, "[deploy]", randomUUID(), 404);
    assert.equal(f.starts.length, 0);
  }
});

test("a busy Atom retries before dispatch but a lost send acknowledgement never sends twice", async t => {
  const f = await setup(t);
  const { id: atom } = await f.call("create", { kind: "atom", name: "Inbox", size: "small", harness: "claude_code", modelProvider: "anthropic" });
  const job = await f.create({ atom, retries: 2 });
  const text = "[deploy] private retry test";
  const delivery = randomUUID();
  await f.hook(job, text, delivery);
  const raw = await f.database().one("SELECT p.signing,e.context FROM schedule_policies p JOIN schedule_events e ON p.schedule=e.schedule");
  redacted(raw, job.signingSecret, text);
  await f.tick();
  const [first] = (await f.job(job.id)).history;
  assert.equal(first.state, "Retrying");
  assert.equal(first.attempt, 1);
  assert.equal(f.sent.length, 0);
  f.working = false;
  f.lostAck = true;
  await f.database().run("UPDATE schedule_events SET ready=0");
  await f.tick();
  const [last] = (await f.job(job.id)).history;
  assert.equal(last.id, first.id);
  assert.equal(last.state, "Failed");
  assert.equal(last.attempt, 2);
  assert.equal((await f.database().one("SELECT context FROM schedule_events")).context, null);
  await f.restart();
  assert.equal((await f.hook(job, text, delivery)).status, "duplicate");
  await f.tick();
  assert.equal(f.sent.length, 1);
  assert(f.sent[0].includes(text));
});

test("pausing while a new task is provisioning blocks its first prompt", async t => {
  const f = await setup(t);
  const job = await f.create();
  await f.hook(job, "[deploy] change access during setup");
  f.beforeSend = async () => f.call("schedulePause", { id: job.id });
  await f.tick();
  assert.equal(f.starts.length, 0);
  const current = await f.job(job.id);
  assert.equal(current.state, "Paused");
  assert.equal(current.history[0].state, "Failed");
  assert.equal((await f.call("overview")).workspaces[0].machines.length, 0);
});

test("capacity retries keep the approved size, spend once and stop at their bound", async t => {
  const f = await setup(t);
  const job = await f.create({ retries: 1 });
  f.sizes[0].available = false;
  await f.hook(job, "[deploy] unavailable");
  await f.tick();
  assert.equal((await f.job(job.id)).history[0].state, "Retrying");
  await f.database().run("UPDATE schedule_events SET ready=0");
  await f.tick();
  assert.equal((await f.job(job.id)).history[0].state, "Skipped");
  assert.equal((await f.call("usage")).length, 0);
  await f.hook(job, "[deploy] available soon");
  await f.tick();
  f.sizes[0].available = true;
  await f.database().run("UPDATE schedule_events SET ready=0");
  await f.tick();
  const usage = await f.call("usage");
  assert.equal(usage.length, 1);
  assert.equal(usage[0].size, "small");
  assert.equal(f.starts.length, 1);
});

test("replacing a connection revokes matching approvals without pausing unrelated providers", async t => {
  const f = await setup(t);
  const job = await f.create();
  await f.call("connect", { provider: "openai", key: secret() });
  assert.equal((await f.job(job.id)).state, "Active");
  await f.hook(job, "[deploy] waiting");
  await f.call("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
  const current = await f.job(job.id);
  assert.equal(current.state, "Paused");
  assert.equal(current.queued, 0);
  assert.equal(current.history[0].state, "Cancelled");
  await f.tick();
  assert.equal(f.starts.length, 0);
});

test("recovery retries only preflight, not a possibly dispatched prompt", async t => {
  const f = await setup(t);
  const job = await f.create();
  await f.hook(job, "[deploy] preflight");
  await f.hook(job, "[deploy] uncertain");
  const [uncertain, preflight] = (await f.job(job.id)).history;
  await f.database().run("UPDATE schedule_runs SET state='Checking' WHERE id=?", preflight.id);
  await f.database().run("UPDATE schedule_runs SET state='Sending' WHERE id=?", uncertain.id);
  await f.restart();
  await f.tick();
  assert.equal(f.starts.length, 1);
  assert(f.starts[0].prompt.includes("preflight"));
  const history = (await f.job(job.id)).history;
  assert.equal(history.find(r => r.id === uncertain.id).state, "Interrupted");
  assert.equal(history.find(r => r.id === preflight.id).state, "Running");
});

test("a missing Atom acknowledgement cannot borrow a replacement connection", async t => {
  const f = await setup(t);
  const { id: atom } = await f.call("create", { kind: "atom", name: "Reader", size: "small" });
  const job = await f.create({ atom });
  f.working = false;
  f.lostAck = true;
  await f.hook(job, "[deploy] pin connection");
  await f.tick();
  assert.equal(f.sent.length, 1);
  assert.ok(await f.credential());
  f.working = true;
  await f.call("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
  await f.tick();
  assert.equal(await f.credential(), null);
  f.working = false;
  await f.tick();
  assert.equal((await f.job(job.id)).history[0].state, "Completed");
  assert.ok(await f.credential());
  assert.equal(f.sent.length, 1);
});

test("an older interval pauses until the runner confirms the rate and account", async t => {
  const f = await setup(t);
  const job = await f.create({ trigger: { type: "interval" } });
  await f.database().run("DELETE FROM schedule_policies");
  await f.database().run("UPDATE schedules SET due=0");
  await f.restart();
  await f.tick();
  assert.equal((await f.job(job.id)).state, "Paused");
  assert.equal(f.starts.length, 0);
  await f.call("scheduleEnable", { id: job.id }, 409);
  await f.call("scheduleEnable", { id: job.id, consent: f.consent });
  assert.equal((await f.job(job.id)).state, "Active");
});

test("an older manual client cannot jump ahead of a queued event", async t => {
  const f = await setup(t);
  const job = await f.create();
  await f.hook(job, "[deploy] first");
  const manual = await f.call("scheduleRun", { id: job.id });
  assert.equal(f.starts.length, 0);
  await f.tick();
  assert(f.starts[0].prompt.includes("[deploy] first"));
  f.working = false;
  await f.tick();
  assert(f.starts[1].prompt.endsWith(`[Automation run ${manual.id}]`));
});

test("an Atom in transit stays active and retries without reserving a second machine", async t => {
  const f = await setup(t);
  const { id: atom } = await f.call("create", { kind: "atom", name: "Reader", size: "small" });
  const job = await f.create({ atom, retries: 1 });
  await f.hook(job, "[deploy] busy");
  await f.database().run("UPDATE machines SET state='starting' WHERE id=?", atom);
  await f.tick();
  const waiting = await f.job(job.id);
  assert.equal(waiting.state, "Active");
  assert.equal(waiting.history[0].state, "Retrying");
  await f.database().run("UPDATE machines SET state='running' WHERE id=?", atom);
  await f.database().run("UPDATE schedule_events SET ready=0");
  f.working = false;
  await f.tick();
  assert.equal(f.sent.length, 1);
  assert.equal(f.starts.length, 1);
});

test("changing an unversioned branch cancels queued work and rejects stale setup approval", async t => {
  const f = await setup(t);
  const runner = await f.signup("runner");
  await runner.call("join", await f.call("invite"));
  const consent = await f.connect(runner);
  const { id: project } = await f.call("project", { repo: "owner/repo", audience: "workspace" });
  await f.call("projectSettings", { id: project, branch: "main" });
  const { id } = await f.create({ runner: runner.id, project, consent: undefined });
  const accept = { id, consent, expectedSetup: 0, expectedBranch: "main" };
  const job = await runner.call("scheduleEnable", accept);
  await f.hook(job, "[deploy] on main");
  await f.call("projectSettings", { id: project, branch: "other" });
  await f.tick();
  assert.equal(f.starts.length, 0);
  const paused = await f.job(id);
  assert.equal(paused.state, "Paused");
  assert.equal(paused.queued, 0);
  await runner.call("scheduleEnable", accept, 409);
  await runner.call("scheduleEnable", { ...accept, expectedBranch: "other" });
  await f.tick();
  assert.equal(f.starts.length, 0);
});

for (const destination of ["project", "atom"]) {
  test(`briefly revoking a ${destination} grant retires the signature and queued events`, async t => {
    const f = await setup(t);
    const runner = await f.signup("runner");
    await runner.call("join", await f.call("invite"));
    const consent = await f.connect(runner);
    const owner = destination === "atom" ? runner.call : f.call;
    const resource = destination === "atom"
      ? await owner("create", { kind: "atom", size: "small", name: "Inbox" })
      : await owner("project", { repo: "owner/repo" });
    const share = audience => owner("share", { id: resource.id, audience, users: [] });
    await share("workspace");
    const { id } = await f.create({ runner: runner.id, [destination]: resource.id, consent: undefined });
    const job = await runner.call("scheduleEnable", { id, consent, expectedSetup: 0 });
    await f.hook(job, "[deploy] before revoke");
    await share("private");
    await share("workspace");
    await f.hook(job, "[deploy] after revoke", randomUUID(), 404);
    const state = await f.job(id);
    assert.equal(state.state, "Paused");
    assert.equal(state.history[0].state, "Cancelled");
    const row = await f.database().one("SELECT signing,approval FROM schedule_policies WHERE schedule=?", id);
    assert.equal(row.signing, null);
    assert.equal(row.approval, null);
    f.working = false;
    await f.tick();
    assert.equal(f.starts.length, destination === "atom" ? 1 : 0);
    assert.equal(f.sent.length, 0);
  });
}

test("a legacy-shaped interval cannot accept a new model connection without consent", async t => {
  const f = await setup(t);
  const runner = await f.signup("runner");
  await runner.call("join", await f.call("invite"));
  const consent = await f.connect(runner);
  const { id } = await f.create({ runner: runner.id, trigger: undefined, consent: undefined });
  await runner.call("scheduleEnable", { id }, 409);
  await runner.call("scheduleEnable", { id, consent });
  const replacement = await f.connect(runner);
  await runner.call("scheduleEnable", { id }, 409);
  await runner.call("scheduleEnable", { id, consent }, 409);
  await runner.call("scheduleEnable", { id, consent: replacement });
  assert.equal((await f.job(id)).state, "Active");
});

test("an unreadable queued event cannot block a healthy schedule or spend a run", async t => {
  const f = await setup(t);
  const bad = await f.create({ cap: 1 });
  const good = await f.create();
  await f.hook(bad, "[deploy] unavailable");
  await f.hook(good, "[deploy] healthy");
  await f.database().run("UPDATE schedule_events SET context='invalid' WHERE schedule=?", bad.id);
  await f.tick();
  assert.equal(f.starts.length, 1);
  assert(f.starts[0].prompt.includes("healthy"));
  const [failed] = (await f.job(bad.id)).history;
  assert.equal(failed.state, "Cancelled");
  assert.match(failed.reason, /decrypt/);
  assert.equal((await f.hook(bad, "[deploy] recovered")).status, "accepted");
});

test("a confirmed allocation failure releases the cap and retries the same event only after cleanup", async t => {
  const f = await setup(t);
  const job = await f.create({ retries: 1, cap: 1 });
  await f.hook(job, "[deploy] retry allocation");
  f.beforeAllocation = () => { throw Object.assign(new Error("Unavailable"), { status: 502 }); };
  await f.tick();
  const [first] = (await f.job(job.id)).history;
  assert.equal(first.state, "Retrying");
  assert.equal(f.starts.length, 0);
  assert.equal((await f.call("usage"))[0].seconds, 0);
  f.beforeAllocation = null;
  await f.database().run("UPDATE schedule_events SET ready=0");
  await f.tick();
  assert.equal(f.starts.length, 1);
  assert(f.starts[0].prompt.includes("[deploy] retry allocation"));
  const [last] = (await f.job(job.id)).history;
  assert.equal(last.id, first.id);
  assert.equal(last.attempt, 2);
  assert.equal(last.state, "Running");
});

test("a busy Atom on wake retries without another resume or prompt", async t => {
  const f = await setup(t);
  const { id: atom } = await f.call("create", { kind: "atom", name: "Inbox", size: "small" });
  await f.call("stop", { id: atom });
  const job = await f.create({ atom, retries: 1, cap: 1 });
  await f.hook(job, "[deploy] wake");
  await f.tick();
  assert.equal((await f.job(job.id)).history[0].state, "Retrying");
  assert.equal(f.sent.length, 0);
  f.working = false;
  await f.database().run("UPDATE schedule_events SET ready=0");
  await f.tick();
  assert.equal(f.sent.length, 1);
  assert.equal(f.starts.length, 2);
});
