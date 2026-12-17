import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { request } from "node:http";
import test from "node:test";
import pg from "pg";
import { deliveryGithub } from "./fixture-delivery-github.mjs";
import { hostedFixture } from "./fixture-hosted.mjs";
import { checkHostedRestore } from "./fixture-hosted-restore.mjs";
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

async function fixture(t, createGuest, delivery) {
  let code, session;
  const f = await hostedFixture({ workflows: !delivery, createGuest, delivery, upgrade: !!delivery, mail: message => { code = message.code; } });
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
  const { id: project } = await post("provision", { repo: "studio/demo", github: delivery?.key ?? secret(), anthropic: "sk-ant-api-" + secret(),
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
  async function teammate(email) {
    const owner = session;
    const user = { email, password: secret() };
    await post("onboarding/start", { email }, 200, null);
    await post("onboarding/finish", { ...user, code, name: "Alex" }, 200, null);
    await post("api/auth/sign-in/email", user, 200, null);
    const token = session;
    session = owner;
    return (path, data, status) => post(path, data, status, token);
  }
  return { f, store, workspace, project, post, submit, command, receipt, run, policy, schedule, desktop, webhook, login, teammate };
}

test("v7 leaves a burst queued without a claim or charge and permits a stop to free capacity", options, async t => {
  const { f, desktop, post, run, store } = await fixture(t, undefined, await deliveryGithub(t));
  const boat = f.transport.boat;
  f.transport.boat = async (op, ...args) => op === "limits" ? JSON.stringify({
    machineTypes: [{ type: "small", available: true }],
    currentLimits: { activeSandboxes: 1, creationRatePerMinute: 12, creationRequestsPerHour: 60, creationRequestsPerDay: 200 },
  }) : boat(op, ...args);
  await f.restart();
  const create = requestId => post("desktop/create", { ...desktop, requestId, prompt: "Check the project" }, 202);
  const receipt = requestId => post("desktop/receipt", { ...desktop, requestId });
  const first = randomUUID(), next = randomUUID();
  await Promise.all([create(first), create(first)]);
  await f.worker.drain();
  const { taskId } = await receipt(first);
  assert(taskId);
  const queued = await create(next);
  await f.worker.drain();
  assert.equal((await create(next)).id, queued.id);
  assert.equal((await receipt(next)).state, "queued");
  assert.equal((await store.one("SELECT attempts FROM dispatch_jobs WHERE id=?", queued.id)).attempts, 0);
  assert.equal((await store.all("SELECT * FROM usage")).length, 1);
  await run("taskStop", { id: taskId });
  await f.worker.drain();
  assert.equal((await receipt(next)).status, 201);
  assert.equal(f.launches.length, 2);
  assert.equal((await store.all("SELECT * FROM usage")).length, 2);
  await run("taskStop", { id: (await receipt(next)).taskId });
  const third = randomUUID(), fourth = randomUUID();
  await create(third);
  await f.worker.drain();
  await run("taskStop", { id: (await receipt(third)).taskId });
  await create(fourth);
  await f.restart();
  await f.worker.drain();
  assert.equal((await receipt(fourth)).state, "queued");
  assert.equal((await store.all("SELECT * FROM usage")).length, 3);
  await store.run(`UPDATE usage SET started=started-60,"end"="end"-60 WHERE machine=?`, taskId);
  await f.worker.drain();
  assert.equal((await receipt(fourth)).status, 201);
  assert.equal(f.launches.length, 4);
});

test("a full v7 queue admits an owner stop and cancels earlier queued resumes of that task only", options, async t => {
  const { f, desktop, post, run, store, submit, command, receipt } = await fixture(t, undefined, await deliveryGithub(t));
  const create = async () => {
    const requestId = randomUUID();
    await post("desktop/create", { ...desktop, requestId, prompt: "Run a check" }, 202);
    await f.worker.drain();
    const { taskId } = await post("desktop/receipt", { ...desktop, requestId });
    assert(taskId);
    return taskId;
  };
  const first = await create(), second = await create(), third = await create();
  for (const id of [first, second]) await run("taskStop", { id });
  const resume = id => command("taskResume", { id, size: "small", weight: 1, confirm: true });
  const pending = resume(first), other = resume(second);
  await submit(pending);
  await submit(other);
  for (let i = 0; i < 30; i++) await submit(resume(first));
  await submit(resume(second), 429);
  const stop = command("taskStop", { id: first });
  await submit(stop);
  await submit(command("taskStop", { id: first }), 429);
  const liveStop = command("taskStop", { id: third });
  await submit(liveStop);
  await f.worker.drain();
  await f.worker.drain();
  assert.equal((await receipt(stop)).status, 200);
  assert.equal((await receipt(liveStop)).status, 200);
  assert.equal((await receipt(pending)).status, 409);
  assert.equal((await receipt(other, 202)).state, "queued");
  await store.run(`UPDATE usage SET started=started-60,"end"="end"-60`);
  await f.worker.drain();
  assert.equal((await receipt(other)).status, 200);
  assert.equal((await store.one("SELECT state FROM machines WHERE id=?", first)).state, "stopped");
  assert.equal((await store.all("SELECT * FROM usage")).length, 4);
});

async function deliveryTask(t) {
  const github = await deliveryGithub(t);
  const context = await fixture(t, undefined, github);
  const { f, desktop, post, run } = context;
  const requestId = randomUUID();
  await post("desktop/create", { ...desktop, requestId, prompt: "Show the item count" }, 202);
  await f.worker.drain();
  const { taskId: id, status } = await post("desktop/receipt", { ...desktop, requestId });
  assert.equal(status, 201);
  const scope = { ...desktop, id };
  async function answer(pattern) {
    for (let i = 0; i < 60; i++) {
      await f.worker.maintain();
      const chat = await post("desktop/read", scope);
      if (!chat.working && pattern.test(chat.messages.at(-1)?.text)) return chat;
      await wait(100);
    }
    assert.fail("Guest never finished: " + pattern);
  }
  await answer(/Local test passed/);
  const call = (action, data, expected) => run(action, { id, ...data }, expected);
  return { ...context, github, id, scope, call, answer };
}

test("hosted v7 publishes approved changes, fixes one failed check after restart and replies without merging", options, async t => {
  const { f, post, id, call, github, store, answer } = await deliveryTask(t);
  assert.equal((await f.owner.stats()).version, 7);
  await assert.rejects(deployment({ ...f.apiConfig, delivery: false }), /privileges|mismatch/);
  await assert.rejects(deployment({ ...f.apiConfig, previewDomain: "other.site.test" }), /domain mismatch/);
  const overview = await post("overview", {});
  assert(overview.delivery && overview.publishing && overview.portPreviews);
  assert(overview.workspaces[0].machines[0].publishable);
  const { head, change } = await call("deliveryDiff");
  assert.deepEqual(change.files, ["label.cjs"]);
  const publish = { head, digest: change.digest, title: "Show item count", draft: false, auto: true, testCommand: "node check.cjs" };
  await call("deliveryPublish", { ...publish, digest: "stale" }, 409);
  const pr = await call("deliveryPublish", publish);
  assert.equal(pr.branch, "carbon/task-" + id);
  assert.equal(pr.checks[0].state, "failure");
  await call("deliveryMerge", { head: pr.head, confirm: true }, 409);
  async function tick() {
    await store.run("UPDATE task_delivery SET due=0 WHERE machine=?", id);
    await f.worker.maintain();
    await f.worker.maintain();
    await f.worker.drain();
  }
  await tick();
  const chat = await answer(/Fixed plural labels/);
  assert.equal(chat.messages.filter(m => m.text.includes("[Automation run")).length, 1);
  await f.restart();
  await tick();
  const fixed = await call("deliveryStatus");
  assert.equal(fixed.rounds, 1);
  assert.equal(fixed.checks[0].state, "success");
  assert.equal(fixed.number, pr.number);
  assert.deepEqual(github.state.pushes, [pr.head, fixed.head]);
  assert.equal(github.state.opens, 1);
  github.state.reviews.push({ id: 41, user: { type: "User", login: "reviewer" }, author_association: "MEMBER",
    path: "label.cjs", line: 1, body: "Is the plural covered?" });
  const reply = { head: fixed.head, comment: 41, body: "Yes, CI checks it." };
  await call("deliveryReply", reply);
  await call("deliveryMerge", { head: pr.head, confirm: true }, 409);
  await call("deliveryMerge", { head: fixed.head }, 409);
  github.state.writable = false;
  await call("deliveryReply", reply, 403);
  assert.deepEqual(github.state.replies, [reply.body]);
  assert.equal(github.state.merges, 0);
  assert.equal((await store.all("SELECT id FROM dispatch_jobs WHERE action='delivery'")).length, 2);
});

test("a hosted hold fences an active automatic test before the worker can push", options, async t => {
  const { f, id, call, github, store, answer, submit, command, receipt } = await deliveryTask(t);
  const { head, change } = await call("deliveryDiff");
  await call("deliveryPublish", { head, digest: change.digest, title: "Show item count",
    draft: false, auto: true, testCommand: "node check.cjs" });
  async function tick() {
    await store.run("UPDATE task_delivery SET due=0 WHERE machine=?", id);
    await f.worker.maintain();
    await f.worker.drain();
  }
  await tick();
  await answer(/Fixed plural labels/);
  const hold = command("deliveryHold", { id, hold: true });
  const { boat } = f.transport;
  let requested = false;
  f.transport.boat = async (...args) => {
    if (args.at(-1) === "node check.cjs") {
      await submit(hold);
      requested = true;
    }
    return boat(...args);
  };
  await f.restart();
  await tick();
  assert(requested);
  await f.worker.drain();
  assert.equal((await receipt(hold)).result.hold, true);
  assert.equal(github.state.pushes.length, 1);
  const resumed = await call("deliveryHold", { hold: false });
  assert.equal(resumed.hold, false);
  assert.equal(resumed.auto, false);
  assert.equal(github.state.pushes.length, 1);
});

for (const limit of ["workspace", "global"]) {
  test(`a hosted hold blocks an in-flight push at the ${limit} queue limit`, options, async t => {
    const { f, id, call, github, store, answer, submit, command, receipt, workspace } = await deliveryTask(t);
    const { head, change } = await call("deliveryDiff");
    await call("deliveryPublish", { head, digest: change.digest, title: "Edit", draft: false, auto: true, testCommand: "node check.cjs" });
    async function tick() {
      await store.run("UPDATE task_delivery SET due=0 WHERE machine=?", id);
      await f.worker.maintain();
      await f.worker.drain();
    }
    await tick();
    await answer(/Fixed plural labels/);
    const hold = command("deliveryHold", { id, hold: true });
    const { boat } = f.transport;
    let admission;
    f.transport.boat = async (...args) => {
      if (args.at(-1) === "node check.cjs") {
        const total = limit === "global" ? 255 : 31;
        if (limit === "global") await store.exec(`INSERT INTO workspaces(id,name)
          SELECT 'load-'||n,'Load' FROM generate_series(0,7) n`);
        try {
          for (let n = 0; n < total; n++) {
            await f.owner.queue.enqueue({ workspace: limit === "global" ? `load-${Math.floor(n / 32)}` : workspace,
              member: "load", keyId: "load", requestId: randomUUID(), action: "workflow", expires: now() + 900,
              workflow: { action: "deliveryStatus", data: { id } } });
          }
          await submit(command("deliveryStatus", { id }), 429);
          const accepted = await submit(hold);
          assert.equal((await submit(hold)).id, accepted.id);
          await submit(command("deliveryHold", { id, hold: true }), 429);
          assert.deepEqual(await store.all("SELECT job FROM hosted_holds WHERE machine=?", id), [{ job: accepted.id }]);
          admission = true;
        } catch (error) {
          admission = error;
        } finally {
          await store.run("DELETE FROM dispatch_jobs WHERE issuer='load'");
        }
      }
      return boat(...args);
    };
    await f.restart();
    await tick();
    if (admission instanceof Error) throw admission;
    assert.equal(admission, true);
    await f.worker.drain();
    assert.equal((await receipt(hold)).result.hold, true);
    assert.equal(github.state.pushes.length, 1);
  });
}

test("v7 grants only task metadata to the API and rejects unsafe activation", options, async t => {
  const delivery = await deliveryGithub(t);
  const f = await hostedFixture({ delivery, mail() {} });
  t.after(f.close);
  await assert.rejects(deployment({ ...f.apiConfig, delivery: "true" }), /Invalid delivery/);
  await assert.rejects(deployment({ ...f.apiConfig, publisher: delivery.publisher }), /publishing/);
  await assert.rejects(deployment({ ...f.apiConfig, previewDomain: "apps.example.test" }), /dedicated HTTPS/);
  for (const [role, query] of [
    ["api", "SELECT data FROM task_delivery"], ["api", "UPDATE task_delivery SET held=0"],
    ["api", "DELETE FROM hosted_holds"], ["api", "DELETE FROM hosted_preview_grants"],
    ["api", "INSERT INTO hosted_handoffs DEFAULT VALUES"], ["api", "SELECT ciphertext FROM provider_connections"],
    ["worker", "SELECT token FROM session"], ["worker", "INSERT INTO members DEFAULT VALUES"],
    ["setup", "SELECT * FROM hosted_work"], ["billing", "SELECT * FROM hosted_handoffs"],
  ]) {
    const client = new pg.Client({ connectionString: f.db(role) });
    await client.connect();
    try { await assert.rejects(client.query(query), { code: "42501" }); }
    finally { await client.end(); }
  }
});

test("hosted v7 scopes live preview, transcript and replies to one revocable handoff", options, async t => {
  const { f, post, id, scope, call, teammate, command, answer, workspace, store } = await deliveryTask(t);
  const email = "teammate@example.test";
  const guest = await teammate(email);
  async function guestRun(action, data) {
    const body = command(action, { id, ...data });
    await guest("workflows/submit", body, 202);
    await f.worker.drain();
    const receipt = await guest("workflows/receipt", { workspace, requestId: body.requestId });
    assert.equal(receipt.status, 200, action);
    return receipt.result;
  }
  const browse = (link, cookie = "", code) => new Promise((resolve, reject) => {
    const { host, origin } = new URL(link.url);
    const req = request({ hostname: "127.0.0.1", port: f.worker.previewServer.address().port, headers: { host, origin, cookie },
      method: code ? "POST" : "GET", path: code ? "/_carbon/redeem" : "/" }, res => {
      let text = "";
      res.on("data", chunk => { text += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, text: text.trim(), cookie: res.headers["set-cookie"]?.[0].split(";")[0] }));
    });
    req.on("error", reject);
    req.end(code);
  });
  await guest("desktop/read", scope, 403);
  assert.deepEqual((await guest("overview", {})).workspaces, []);
  await call("previewCreate", { port: 7412 }, 400);
  await call("previewCreate", { port: 3000 });
  const [link] = await call("previewList");
  const preview = link.id;
  assert.equal((await browse(link)).status, 401);
  await call("previewShare", { preview, shared: true }, 409);
  const consent = { size: "small", weight: 1, confirm: true, accessRevision: 0 };
  await call("teamGrant", { email, ...consent, confirm: false }, 409);
  const { grant } = await call("teamGrant", { email, ...consent });
  const [team] = (await guest("overview", {})).workspaces;
  assert.equal(team.owner, false);
  assert.deepEqual(team.members, []);
  assert.deepEqual([team.plan, team.expires, team.used, team.reserved], [null, null, 0, 0]);
  assert.equal(team.machines[0].handoff.grant, grant);
  assert.equal((await guest("desktop/read", scope)).messages.length, 2);
  for (const action of ["deliveryDiff","taskResume","teamGrant","previewShare"]) {
    await guest("workflows/submit", command(action, { id }), 403);
  }
  await guest("desktop/reply", { ...scope, requestId: randomUUID(), prompt: "Wrong route" }, 403);
  await call("deliveryDiff", {}, 403);
  assert.deepEqual(await guestRun("previewList"), []);
  await call("previewShare", { preview, shared: true }, 409);
  await call("previewShare", { preview, shared: true, grant });
  const { url } = await guestRun("previewOpen", { preview });
  const { cookie, status } = await browse(link, "", new URL(url).hash.slice(1));
  assert.equal(status, 204);
  assert.equal((await browse(link, cookie)).text, "2 item");
  const reply = { grant, prompt: "Verify the handoff" };
  await guestRun("teamReply", reply);
  await answer(/Handoff verified/);
  const pending = command("teamReply", { id, ...reply });
  await guest("workflows/submit", pending, 202);
  const delayed = command("teamGrant", { id, email, ...consent, accessRevision: 1 });
  await post("workflows/submit", delayed, 409);
  await post("team/revoke", { id, workspace, grant });
  await guest("desktop/read", scope, 403);
  assert.equal((await browse(link, cookie)).status, 403);
  assert.deepEqual((await guest("overview", {})).workspaces, []);
  await f.worker.drain();
  assert.equal((await store.one("SELECT status FROM dispatch_jobs WHERE request=?", pending.requestId)).status, 403);
  assert.deepEqual((await guest("overview", {})).workspaces, []);
  await post("workflows/submit", command("teamGrant", { id, ...consent, email }), 409);
  const next = await call("teamGrant", { ...consent, email, accessRevision: 1 });
  assert.notEqual(next.grant, grant);
  await call("previewShare", { preview, shared: true, grant }, 409);
  assert.deepEqual(await guestRun("previewList"), []);
  assert.equal((await browse(link, cookie)).status, 403);
  await post("team/revoke", { id, workspace, grant: next.grant });
  assert.equal((await call("deliveryStatus")).hold, true);
  await call("taskStop");
  await call("taskResume", { ...consent, weight: 2 }, 409);
  await call("taskResume", consent);
  assert.equal((await call("previewList"))[0].id, link.id);
  await call("taskStop");
  assert(!await store.one('SELECT 1 FROM usage WHERE "end">?', now()));
});

test("hosted backup restores v7 access, queues, billing and monitoring without replaying work", options, async t => {
  const { f, id, call, teammate, command, submit, github } = await deliveryTask(t);
  const { head, change } = await call("deliveryDiff");
  await call("deliveryPublish", { head, digest: change.digest, title: "Edit", draft: true, auto: false });
  await call("previewCreate", { port: 3000 });
  const [link] = await call("previewList");
  const email = "teammate@example.test";
  await teammate(email);
  const { grant } = await call("teamGrant", { email, confirm: true, size: "small", weight: 1, accessRevision: 0 });
  await call("previewShare", { preview: link.id, shared: true, grant });
  await submit(command("previewList", { id }));
  await checkHostedRestore(f);
  assert.equal(github.state.pushes.length, 1);
  assert.equal(github.state.opens, 1);
});

test("owners can revoke a suspended handoff without renewing or exposing a transcript", options, async t => {
  const { post, id, scope, call, teammate, workspace, store } = await deliveryTask(t);
  const email = "teammate@example.test";
  const guest = await teammate(email);
  const { grant } = await call("teamGrant", { email, confirm: true, size: "small", weight: 1, accessRevision: 0 });
  const { expires } = await store.one("SELECT expires FROM workspaces WHERE id=?", workspace);
  for (const end of [expires - 1, now() - 1]) {
    await store.run("UPDATE workspaces SET expires=? WHERE id=?", end, workspace);
    const [owner] = (await post("overview", {})).workspaces;
    assert.equal(owner.plan, null);
    assert.deepEqual(owner.machines, []);
    assert.deepEqual(owner.handoffs, [{ id, grant, email }]);
    assert.deepEqual((await guest("overview", {})).workspaces, []);
    await guest("desktop/read", scope, 402);
  }
  await guest("team/revoke", { workspace, id, grant }, 403);
  await post("team/revoke", { workspace, id, grant });
  assert.deepEqual((await post("overview", {})).workspaces[0].handoffs, []);
  await store.run("UPDATE workspaces SET expires=? WHERE id=?", expires, workspace);
  assert.equal((await post("overview", {})).workspaces[0].plan, "plus");
  await guest("desktop/read", scope, 403);
  assert.equal((await call("deliveryStatus")).hold, true);
});

test("hosted delivery: the queued task runs a real checkout test once and cannot publish, preview or share", options, async t => {
  const github = await deliveryGithub(t);
  const { f, post, desktop, store, command, submit } = await fixture(t, github.createGuest);
  const task = { ...desktop, requestId: randomUUID(), prompt: "ISS-1: Show the item count\nUse the right plural." };
  const receipt = await post("desktop/create", task, 202);
  assert.equal((await post("desktop/create", task, 202)).id, receipt.id);
  await f.restart();
  assert.equal(f.launches.length, 0);
  await f.worker.drain();
  const result = await post("desktop/receipt", { ...desktop, requestId: task.requestId });
  assert.equal(result.status, 201);
  const scope = { ...desktop, id: result.taskId };
  const read = () => post("desktop/read", scope);
  let saved;
  for (let i = 0; i < 60; i++) {
    await f.worker.maintain();
    saved = await read();
    if (!saved.working && saved.messages.at(-1)?.role === "assistant") break;
    await wait(100);
  }
  assert.equal(saved.working, false, "The guest never finished the turn");
  assert.equal(saved.messages.at(-1)?.role, "assistant");
  await f.restart();
  assert.deepEqual(await post("desktop/create", task), result);
  await f.worker.drain();
  const { messages, working } = await read();
  assert.equal(working, false);
  assert.deepEqual(messages, saved.messages);
  assert.equal(messages.filter(m => m.role === "user" && m.text.includes(task.prompt)).length, 1);
  assert.match(messages.at(-1).text, /Local test passed\. Preview: 2 item\./);
  for (const action of ["deliveryPublish", "previewCreate", "share", "invite", "sharedWrite"]) {
    await post(action, scope, 404);
    await submit(command(action, { id: scope.id }), 400);
  }
  assert.equal(f.launches.length, 1);
  assert.equal((await store.all("SELECT id FROM dispatch_jobs")).length, 1);
  assert.equal((await store.all("SELECT id FROM usage")).length, 1);
  assert(!await store.one('SELECT 1 FROM usage WHERE "end">?', now()));
  assert(!await store.one("SELECT 1 FROM task_delivery"));
  assert(f.github.every(method => method === "GET"));
});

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

async function stoppedAtom({ f, post, desktop, store }) {
  const requestId = randomUUID();
  await post("desktop/create", { ...desktop, kind: "atom", requestId, prompt: "Release lead" }, 202);
  await f.worker.drain();
  const { taskId } = await post("desktop/receipt", { ...desktop, requestId });
  f.transport.api.pulse = async () => ({ working: false, queued: [] });
  await f.restart();
  assert.equal((await store.one("SELECT state FROM machines WHERE id=?", taskId)).state, "stopped");
  return taskId;
}

test("a stopped Atom reserves one compatible desktop write before spending minutes", options, async t => {
  const context = await fixture(t);
  const { f, desktop, post, store } = context;
  const id = await stoppedAtom(context);
  async function reply(status) {
    const requestId = randomUUID();
    const body = { ...desktop, id, requestId, prompt: "Inspect the release" };
    await post("desktop/reply", body, 202);
    await f.worker.drain();
    assert.equal((await post("desktop/receipt", { ...desktop, requestId })).status, status);
    return requestId;
  }
  await store.run("INSERT INTO api_pins VALUES(?,'old','old')", id);
  await reply(409);
  await store.run("DELETE FROM api_pins WHERE machine=?", id);
  await store.run(`INSERT INTO api_writes SELECT workspace,member,'fixture-' || n,issuer,digest,created,machine,1
    FROM api_writes CROSS JOIN generate_series(1,99) n WHERE machine=?`, id);
  await reply(429);
  assert.equal((await store.one("SELECT state FROM machines WHERE id=?", id)).state, "stopped");
  assert.equal((await store.all("SELECT id FROM usage")).length, 1);
  await store.run("DELETE FROM api_writes WHERE request='fixture-1'");
  const request = await reply(202);
  assert.equal((await store.one("SELECT accepted FROM api_writes WHERE request=?", request)).accepted, 1);
  assert.equal((await store.all("SELECT id FROM usage")).length, 2);
});

test("a transient Atom resume retries after cleanup but an unconfirmed send never repeats", options, async t => {
  const context = await fixture(t);
  const { f, store, run, schedule } = context;
  let resumes = 0, sends = 0, reads = 0;
  const { boat, api } = f.transport;
  f.transport.boat = async (op, ...args) => {
    if (op === "resume" && ++resumes === 1) throw Object.assign(new Error("Transient"), { status: 502 });
    return boat(op, ...args);
  };
  const atom = await stoppedAtom(context);
  const { id } = await run("scheduleCreate", { ...schedule, atom, project: undefined, retries: 3 });
  await run("scheduleRun", { id });
  await f.worker.maintain();
  await f.worker.drain();
  assert.equal((await store.one("SELECT state FROM schedule_runs")).state, "Retrying");
  assert.equal((await store.one("SELECT state FROM machines")).state, "stopped");
  assert(!await store.one('SELECT 1 FROM usage WHERE "end">?', now()));
  const chat = api.chat;
  api.chat = async (conn, machine, prompt, ...args) => {
    if (!prompt && ++reads === 1) throw Object.assign(new Error("Read unavailable"), { status: 502 });
    if (prompt) {
      sends++;
      throw Object.assign(new Error("Lost acknowledgement"), { status: 502 });
    }
    return { ...await chat(conn, machine, prompt, ...args), working: false };
  };
  await store.run("UPDATE schedule_events SET ready=0");
  await f.worker.maintain();
  await f.worker.drain();
  assert.equal((await store.one("SELECT state FROM schedule_runs")).state, "Retrying");
  assert.equal((await store.one("SELECT state FROM machines")).state, "running");
  assert.equal(sends, 0);
  await store.run("UPDATE schedule_events SET ready=0");
  for (let i = 0; i < 3; i++) {
    await f.worker.maintain();
    await f.worker.drain();
  }
  assert.equal((await store.one("SELECT state FROM schedule_runs")).state, "Failed");
  assert.equal(resumes, 2);
  assert.equal(sends, 1);
});

test("a failed first provider write cannot strand a disk when cleanup loses the label", options, async t => {
  const { f, desktop, post, store } = await fixture(t);
  await store.run(`CREATE FUNCTION refuse_initial_save() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'initial save unavailable'; END; $$ LANGUAGE plpgsql`);
  await store.run(`CREATE TRIGGER initial_save BEFORE UPDATE OF provider ON machines
    FOR EACH ROW WHEN (OLD.state='starting') EXECUTE FUNCTION refuse_initial_save()`);
  const { boat } = f.transport;
  const attempts = [];
  let missingLabel = false;
  f.transport.boat = async (op, ...args) => {
    if (op === "delete") {
      attempts.push((await store.one("SELECT provider FROM machines")).provider);
      missingLabel = true;
      return;
    }
    const result = await boat(op, ...args);
    if (op !== "list" || !missingLabel) return result;
    const data = JSON.parse(result);
    data.sandboxes = args[0] === "--all" ? data.sandboxes.map(vm => ({ ...vm, labels: {} })) : [];
    return JSON.stringify(data);
  };
  await f.restart();
  await post("desktop/create", { ...desktop, requestId: randomUUID(), prompt: "Test initial save" }, 202);
  await f.worker.drain();
  await f.restart();
  assert.deepEqual(attempts, ["bx_onboarding0"]);
  assert.deepEqual(await store.one("SELECT provider,state FROM machines"), { provider: "bx_onboarding0", state: "deleting" });
  assert((await store.one(`SELECT "end" AS until FROM usage`)).until > now());
  await boat("delete", attempts[0]);
  await f.worker.maintain();
  assert.equal((await store.one("SELECT state FROM machines")).state, "deleted");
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

test("idle results survive shutdown and an automation only finishes on a saved conversation", options, async t => {
  const { f, run, schedule, policy, project, store, desktop, post } = await fixture(t);
  const { id } = await run("scheduleCreate", schedule);
  await run("scheduleRun", { id });
  await run("reviewSettings", { ...policy, enabled: true, mode: "manual" });
  await run("reviewSettings", { project, run: 1 });
  await f.worker.maintain();
  await f.worker.drain();
  await f.worker.drain();
  const { id: runId, machine } = await store.one("SELECT id,machine FROM schedule_runs");
  const { chat } = f.transport.api;
  f.transport.api.pulse = async () => ({ working: false, queued: [] });
  await f.restart();
  assert.equal((await store.all("SELECT id FROM machines WHERE state='running'")).length, 2);
  let reads = 0;
  f.transport.api.chat = async (conn, m, ...args) => {
    if (m.id !== machine) return chat(conn, m, ...args);
    if (++reads === 1) return { session: m.session, working: true, messages: [] };
    return { session: reads === 2 ? "wrong" : m.session, working: false, outcomes: { [runId]: "success" },
      messages: [{ role: "assistant", text: "Final answer" }] };
  };
  for (let i = 0; i < 2; i++) {
    await f.worker.maintain();
    assert.equal((await store.one("SELECT state FROM schedule_runs")).state, "Running");
  }
  await f.worker.maintain();
  assert.equal((await store.one("SELECT state FROM schedule_runs")).state, "Completed");
  assert.equal((await store.one("SELECT state FROM machines WHERE id=?", machine)).state, "stopped");
  const saved = await post("desktop/read", { ...desktop, id: machine });
  assert.equal(saved.working, false);
  assert.equal(saved.messages.at(-1).text, "Final answer");
  for (let i = 0; i < 30 && (await store.one("SELECT state FROM review_rounds")).state === "Reviewing"; i++) {
    await wait(100);
    await f.worker.maintain();
  }
  assert.equal((await store.one("SELECT state FROM review_rounds")).state, "Completed");
  assert.equal(f.launches.length, 2);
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
  for (let n = 0; n < 30; n++) {
    await f.worker.maintain();
    const chat = await post("desktop/read", { ...desktop, id: atom });
    if (!chat.working && chat.messages.at(-1)?.role === "assistant") break;
    if (n === 29) assert.fail("Atom initialization did not finish");
    await wait(100);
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

test("hosted sign-out confirms deletion and withdraws outstanding billing links", options, async t => {
  const { f, workspace, post, store, desktop } = await fixture(t);
  const { url } = await post("portal", { workspace });
  const { verifiedUntil } = (await post("overview", {})).workspaces[0];
  await post("desktop/create", { ...desktop, requestId: randomUUID(), prompt: "Check the deadline" }, 202);
  const claim = await f.owner.queue.claim("drill");
  assert.equal(claim.job.expires, verifiedUntil);
  await f.owner.queue.finish(claim, { status: 409 });
  await store.exec(`CREATE FUNCTION preserve_login() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$;
    CREATE TRIGGER preserve_login BEFORE DELETE ON session FOR EACH ROW EXECUTE FUNCTION preserve_login()`);
  await post("api/auth/sign-out", {}, 503);
  await post("overview", {});
  await store.run("DROP TRIGGER preserve_login ON session");
  await post("api/auth/sign-out", {});
  await post("overview", {}, 401);
  assert.equal((await fetch(f.billing + new URL(url).pathname, { redirect: "manual" })).status, 404);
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
