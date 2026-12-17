import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { RoleProcess } from "./cloudflare/container.mjs";
import { edge as imageEdge } from "./cloudflare/image/start.mjs";
import { deliveryGithub } from "./fixture-delivery-github.mjs";
import { currentLimits, hostedFixture } from "./fixture-hosted.mjs";
import { now, secret } from "./store.mjs";

const bundle = process.env.CARBON_TEST_BETA_EDGE;
const ip = "192.0.2.42";
const native = "tauri://localhost";

function wrapServer(server, { role, url, previewDomain }) {
  imageEdge(server, { ROLE: "boat-" + role, CARBON_SPLIT_URL: url, CARBON_BOAT_PREVIEW_DOMAIN: previewDomain },
    randomUUID(), "a".repeat(64));
}

function binding(config, origin) {
  const service = new RoleProcess(null, { ROLE: "boat-" + config.role, get BETA_MODE() { return config.betaMode; } });
  service.ready = () => ({
    async fetch(request, { redirect }) {
      assert.equal(redirect, "manual");
      const { pathname, search } = new URL(request.url);
      return fetch(origin() + pathname + search, { method: request.method, headers: request.headers, redirect,
        body: request.body && await request.arrayBuffer() });
    },
  });
  return service;
}

async function desktop(f) {
  const { default: edge } = await import(pathToFileURL(bundle));
  const { deployment, previewDomain } = f.apiConfig;
  const limit = () => ({ limit: () => ({ success: true }) });
  const env = {
    DEPLOYMENT: deployment, ACTIVATE: deployment, API_ORIGIN: f.url, PREVIEW_DOMAIN: previewDomain,
    INVITE_ONLY: true, BETA_IPS: ip, BETA_MODE: "login",
    API_LIMIT: limit(), AUTH_LIMIT: limit(), PREVIEW_LIMIT: limit(),
    API: binding(f.apiConfig, () => f.api),
    BILLING: binding(f.billingConfig, () => f.billing), SETUP: binding(f.setupConfig, () => f.setup),
    PREVIEW: binding(f.workerConfig, () => `http://127.0.0.1:${f.worker.previewServer.address().port}`),
  };
  async function stage(mode) {
    await f.startApi(mode);
    await send("/plans", 503);
    env.BETA_MODE = mode;
  }
  async function send(path, status, options = {}) {
    const url = new URL(path, f.url);
    const response = await edge.fetch(new Request(url, {
      ...options, redirect: "manual", headers: { "cf-connecting-ip": ip, ...options.headers },
    }), env);
    assert.equal(response.status, status, `${url.pathname}: expected ${status}, got ${response.status}`);
    return response;
  }
  let session;
  async function post(path, data, status = 200, token = session) {
    const response = await send(path, status, { method: "POST", body: JSON.stringify(data),
      headers: { origin: native, "content-type": "application/json", ...token && { authorization: "Bearer " + token } } });
    if (status !== 404) assert.equal(response.headers.get("access-control-allow-origin"), native);
    if (path === "/api/auth/sign-in/email") {
      session = response.headers.get("set-auth-token");
      assert(session);
      assert.equal(response.headers.get("set-cookie"), null);
    }
    return response.json();
  }
  const webhook = (event, status) => send("/polar", status, { method: "POST", body: event.body,
    headers: { ...event.headers, "cf-connecting-ip": "198.51.100.9", "content-type": "application/json" } });
  return { send, post, webhook, stage };
}

async function checkPreview(f, { send, post }, workspace, id) {
  async function workflow(action, data) {
    const requestId = randomUUID();
    await post("/workflows/submit", { workspace, requestId, action, data: { id, ...data } }, 202);
    await f.worker.drain();
    const receipt = await post("/workflows/receipt", { workspace, requestId });
    assert.equal(receipt.status, 200, action);
    return receipt.result;
  }
  await workflow("previewCreate", { port: 3000 });
  const [link] = await workflow("previewList");
  const preview = link.id;
  await send(link.url, 401);
  const open = new URL((await workflow("previewOpen", { preview })).url);
  assert.equal(open.origin, link.url);
  assert.equal(open.pathname, "/_carbon/open");
  await send(open.origin + open.pathname, 200);
  const redeem = status => send(open.origin + "/_carbon/redeem", status, {
    method: "POST", headers: { origin: open.origin }, body: open.hash.slice(1),
  });
  const granted = await redeem(204);
  const cookie = granted.headers.get("set-cookie").split(";")[0];
  assert.match(cookie, /^__Host-carbon=[\w-]{43}$/);
  await redeem(401);
  const browse = status => send(link.url, status, { headers: { cookie } });
  const response = await browse(200);
  assert.equal((await response.text()).trim(), "2 item");
  await workflow("previewRevoke", { preview });
  await browse(401);
  return workflow;
}

test("compiled beta edge: invited desktop to one paid private task and a revocable preview",
  { skip: !bundle }, async t => {
    const localFetch = globalThis.fetch;
    t.mock.method(globalThis, "fetch", (input, options) => {
      const url = new URL(input instanceof Request ? input.url : input);
      assert.equal(url.hostname, "127.0.0.1");
      return localFetch(input, options);
    });
    const login = { email: "invited@example.test", password: secret() };
    const delivery = { ...await deliveryGithub(t), publisher: undefined };
    const inbox = [];
    const f = await hostedFixture({ delivery, deferWorker: true, mail: message => inbox.push(message),
      betaEmails: login.email, wrapServer });
    t.after(f.close);
    assert.equal((await f.owner.stats()).version, 7);
    const { store } = f.owner;
    const client = await desktop(f);
    const { send, post, webhook, stage } = client;
    const overview = () => post("/overview", {});
    await send("/plans", 403, { headers: { "cf-connecting-ip": "198.51.100.42" } });
    const preflight = await send("/onboarding/start", 204, { method: "OPTIONS",
      headers: { origin: native, "access-control-request-method": "POST" } });
    assert.equal(preflight.headers.get("access-control-allow-origin"), native);
    await post("/onboarding/start", { email: "outsider@example.test" });
    assert.equal(inbox.length, 0);
    await post("/onboarding/start", { email: login.email });
    assert.equal(inbox.length, 1);
    assert.equal(inbox[0].email, login.email);
    await post("/onboarding/finish", { ...login, code: inbox[0].code, name: "Tester" });
    await post("/api/auth/sign-in/email", login);
    const { id: workspace } = await post("/onboarding/workspace", { name: "Studio" });
    const checkout = { workspace, plan: "plus" };
    const invalid = { ...f.polar.signed(workspace), body: "{}" };
    for (const mode of ["login", "billing"]) {
      if (mode === "billing") await stage(mode);
      const limited = await overview();
      assert.deepEqual(limited.hosted, { enrollment: true, checkout: false, setup: false });
      assert.equal(limited.workspaces[0].id, workspace);
      await post("/checkout", checkout, 404);
      await post("/onboarding/setup", { workspace }, 404);
      await post("/provision", {}, 404);
      await post("/desktop/create", { workspace }, 404);
      await post("/workflows/submit", { workspace }, 404);
      await webhook(invalid, mode === "login" ? 404 : 400);
    }

    const teamId = randomUUID(), end = now() + 900;
    f.workerConfig.boatWindow = JSON.stringify({ deployment: f.workerConfig.deployment, teamId, start: now(), end });
    const boat = f.transport.boat;
    let stops = 0;
    f.transport.boat = async (op, ...args) => {
      if (op === "limits") return JSON.stringify({
        currentLimits,
        teamId, activeSandboxes: 0, wallet: { balanceDollars: 0 }, packBalanceSeconds: 0,
        keepGoing: { mode: "fail", enabled: false }, nextStartDollars: 0, canStart: true, startWindowFull: null,
        hasSubscription: true, subscriptionStatus: "active", subscriptionRemainingSeconds: 5000, creditBalanceSeconds: 5000,
        subscriptionCurrentPeriodEnd: new Date((end + 1000) * 1000).toISOString(),
        machineTypes: [{ type: "small", available: true }],
      });
      if (op === "new") assert(Number(args[args.indexOf("--ttl") + 1]) <= end - now());
      if (op === "stop") stops++;
      return boat(op, ...args);
    };
    await f.restart();
    await stage("full");
    await post("/onboarding/setup", { workspace }, 402);
    const handoff = new URL((await post("/checkout", checkout)).url);
    assert.equal(handoff.origin, f.url);
    const redirect = await send(handoff, 303);
    assert.match(redirect.headers.get("location"), /^https:\/\/polar\.sh\/checkout\//);
    await send(handoff, 404);
    assert.equal((await overview()).workspaces[0].plan, null);
    const payment = f.polar.pay(workspace);
    await webhook(payment, 204);
    await webhook(payment, 204);
    assert.equal((await store.all("SELECT digest FROM split_billing_receipts")).length, 1);
    assert.deepEqual(await store.all("SELECT action FROM workspace_log WHERE workspace=? AND actor='polar'", workspace),
      [{ action: "Verified paid subscription" }]);
    assert.equal((await overview()).workspaces[0].plan, "plus");

    const { ticket } = await post("/onboarding/setup", { workspace });
    const setup = { repo: delivery.repo, github: delivery.key, anthropic: "sk-ant-api-" + secret() };
    const { id: project } = await post("/provision", setup, 200, ticket);
    await post("/provision", setup, 403, ticket);
    const current = await overview();
    assert(current.privateTasks && current.portPreviews && !current.publishing);
    const consent = { model: current.versions.anthropic, github: current.versions.github, weight: 1, setup: 0,
      copy: null, branch: "main" };
    const requestId = randomUUID();
    const task = { workspace, project, requestId, prompt: "Show the item count", size: "small", consent };
    const queued = await post("/desktop/create", task, 202);
    assert.deepEqual(await post("/desktop/create", task, 202), queued);
    await f.worker.drain();
    const receipt = await post("/desktop/receipt", { workspace, project, requestId });
    assert.equal(receipt.status, 201);
    assert.equal(receipt.id, queued.id);
    assert.equal((await store.one("SELECT deadline FROM machines WHERE id=?", receipt.taskId)).deadline, end);
    const scope = { workspace, project, id: receipt.taskId };
    let chat;
    for (let i = 0; i < 60; i++) {
      await f.worker.maintain();
      chat = await post("/desktop/read", scope);
      if (!chat.working && chat.messages.at(-1)?.role === "assistant") break;
      await wait(100);
    }
    assert.equal(chat.working, false);
    assert.deepEqual(chat.messages.map(m => m.role), ["user", "assistant"]);
    assert.equal(chat.messages[0].text, task.prompt);
    assert.match(chat.messages[1].text, /Local test passed/);
    const workflow = await checkPreview(f, client, workspace, receipt.taskId);

    await f.restart();
    assert.deepEqual(await post("/desktop/create", task), receipt);
    await f.worker.drain();
    assert.deepEqual((await post("/desktop/read", scope)).messages, chat.messages);
    assert.equal(f.launches.length, 1);
    assert.deepEqual(await store.all("SELECT machine FROM usage"), [{ machine: receipt.taskId }]);

    const state = async () => (await store.one("SELECT state FROM machines WHERE id=?", receipt.taskId)).state;
    if (await state() === "stopped") await workflow("taskResume", { size: "small", weight: 1, confirm: true });
    assert.equal(await state(), "running");
    const before = stops;
    f.polar.customers.get(workspace).active_subscriptions = [];
    await webhook(f.polar.signed(workspace), 204);
    await f.worker.maintain();
    assert.equal(stops, before + 1);
    assert.equal(await state(), "stopped");
    assert(!await store.one('SELECT 1 FROM usage WHERE "end">?', now()));
    assert.equal((await overview()).workspaces[0].plan, null);
    await post("/desktop/read", scope, 402);
    await post("/desktop/create", { ...task, requestId: randomUUID() }, 402);
  });
