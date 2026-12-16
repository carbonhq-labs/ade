import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import test from "node:test";
import { privateTaskDriver } from "./boat.mjs";
import { supervisedBoat } from "./boatWindow.mjs";
import { betaConfigurations } from "./cloudflare/configure.mjs";
import { RoleProcess } from "./cloudflare/container.mjs";
import { reportBoatLimit } from "./cloudflare/image/start.mjs";
import { planAlert } from "./cloudflare/planAlert.mjs";
import { now } from "./plans.mjs";

const deployment = "alert-test";
const teamId = randomUUID();
const window = { deployment, teamId, start: now() - 5, end: now() + 600 };
const limits = {
  teamId, keepGoing: { mode: "fail", enabled: false }, wallet: { balanceDollars: 0 }, packBalanceSeconds: 0,
  nextStartDollars: 0, hasSubscription: true, subscriptionStatus: "active", creditBalanceSeconds: 4000,
  subscriptionRemainingSeconds: 4000, subscriptionCurrentPeriodEnd: new Date((window.end + 5000) * 1000).toISOString(),
  activeSandboxes: 0, machineTypes: [{ type: "small", available: true }], canStart: true, startWindowFull: null,
};
const full = { ...limits, canStart: false, nextStartDollars: null, startWindowFull: { window: "hour", paidBy: null } };
const api = { ROLE: "boat-api", INVITE_ONLY: true, SHARED: { CARBON_SPLIT_NAME: deployment },
  MAIL_TOKEN: randomUUID(), BOAT_ALERT_EMAIL: "owner@example.test" };
const guard = async () => {};
const allocation = { verifyFleet: async () => {} };
const start = send => send("new", "--type", "small", "--ttl", "180");

test("only the supervised worker can reach the private plan alert; no mail settings enter its container", async () => {
  const shared = {
    CARBON_SPLIT_NAME: deployment, CARBON_SPLIT_URL: "https://api.example.test", CARBON_SPLIT_PROFILE: "boat",
    CARBON_BOAT_DELIVERY: "1", CARBON_BOAT_PREVIEW_DOMAIN: "apps.other.test",
    CARBON_BOAT_PROOF_PUBLIC_KEY: generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    CARBON_BOAT_POLAR_ORGANIZATION: randomUUID(), CARBON_BOAT_PLUS_PRODUCT: randomUUID(),
    CARBON_BOAT_PRO_PRODUCT: randomUUID(), CARBON_BOAT_MAX_PRODUCT: randomUUID(),
  };
  const configs = betaConfigurations(shared, { context: "context", build: "a".repeat(64) });
  assert.deepEqual(Object.entries(configs).filter(([, c]) => c.services?.some(s => s.entrypoint === "BoatPlanAlert"))
    .map(([role, c]) => [role, c.services]), [["boat-worker", [
    { binding: "PLAN_ALERT", service: configs["boat-api"].name, entrypoint: "BoatPlanAlert" },
  ]]]);
  const settings = { CARBON_BOAT_APPROVE: deployment, CARBON_ENCRYPTION_SECRET: randomUUID(),
    CARBON_DISPATCH_SECRET: randomUUID(), CARBON_WORKER_SECRET: randomUUID(),
    CARBON_SPLIT_DATABASE_URL: "postgresql://carbon_alert_test_worker:pass@db.example.test/beta?sslmode=verify-full" };
  const binding = { fetch: async () => new Response(null, { status: 204 }) };
  const env = { ...configs["boat-worker"].vars, PLAN_ALERT: binding, ROLE_ENV: JSON.stringify(settings),
    BOAT_CREDENTIAL: randomUUID(), DATABASE_TARGET: "db.example.test/beta", BOAT_WINDOW: JSON.stringify(window) };
  let intercept;
  const container = {
    async interceptOutboundHttp(host, service) { intercept = [host, service]; },
    start({ env }) {
      assert.deepEqual(intercept, ["boat-alert.invalid", binding]);
      assert(!env.PLAN_ALERT && !env.MAIL_TOKEN && !env.BOAT_ALERT_EMAIL);
      this.instance = env.INSTANCE;
      this.running = true;
    },
    setInactivityTimeout() {},
    getTcpPort() {
      return { fetch: async () => new Response(null, { status: 204,
        headers: { "x-carbon-instance": this.instance, "x-carbon-build": env.BUILD } }) };
    },
  };
  const health = new Map();
  health.put = health.set;
  assert(await new RoleProcess(container, env, health).ready());
});

test("blocked startup, start and resume use one fixed, daily idempotent operator email", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const mail = [];
  const send = async (url, options) => {
    mail.push({ url, options });
    return Response.json({ id: "accepted" });
  };
  const onLimit = () => reportBoatLimit((url, init) => planAlert(new Request(url, init), api, send));
  const ops = [];
  const boat = async op => { ops.push(op); return JSON.stringify(full); };
  await assert.rejects(privateTaskDriver(guard, { boat, onLimit },
    { deployment, workerSecret: randomUUID(), boatWindow: window }));
  const command = supervisedBoat(boat, guard, allocation, window, onLimit);
  await assert.rejects(start(command));
  await assert.rejects(command("resume", "bx_test", "--ttl", "180"));
  assert.deepEqual(ops, ["limits", "limits", "limits"]);
  assert.equal(mail.length, 3);
  assert.equal(new Set(mail.map(m => m.options.headers["Idempotency-Key"])).size, 1);
  assert.equal(mail[0].url, "https://api.resend.com/emails");
  const body = JSON.parse(mail[0].options.body);
  assert.deepEqual(body.to, [api.BOAT_ALERT_EMAIL]);
  assert.match(body.text, /Upgrade/);
  assert(!mail[0].options.body.includes(teamId));
  t.mock.timers.tick(86400000);
  await onLimit();
  assert.notEqual(mail[0].options.headers["Idempotency-Key"], mail[3].options.headers["Idempotency-Key"]);
});

test("a racing refusal is checked without retrying the start; failed mail never changes the refusal", async () => {
  const ops = [];
  const diagnostic = Promise.withResolvers();
  let alerts = 0;
  const boat = async op => {
    ops.push(op);
    if (op === "new") throw new Error("start refused");
    return JSON.stringify(ops.length === 1 ? limits : await diagnostic.promise);
  };
  const command = supervisedBoat(boat, guard, allocation, window, async () => {
    alerts++;
    await reportBoatLimit(async () => new Response(null, { status: 503 }));
  });
  await assert.rejects(start(command), /start refused/);
  assert.equal(alerts, 0);
  diagnostic.resolve(full);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(alerts, 1);
  assert.deepEqual(ops, ["limits", "new", "limits"]);
  await assert.rejects(start(command), /included starts/);
  assert.equal(alerts, 2);
  assert.equal(ops.at(-1), "limits");
});

test("loss of the worker lease during a limits read suppresses mail", async () => {
  let lost = false, alerts = 0;
  const check = async () => { if (lost) throw new Error("Lease lost"); };
  const boat = async () => { lost = true; return JSON.stringify(full); };
  await assert.rejects(privateTaskDriver(check, { boat, onLimit: async () => { alerts++; } },
    { deployment, workerSecret: randomUUID(), boatWindow: window }), /included starts/);
  assert(lost);
  assert.equal(alerts, 0);
});

test("Workers must reject a redirect without forwarding mail credentials", async () => {
  const post = new Request("http://boat-alert.invalid/limit", { method: "POST" });
  const calls = [];
  await assert.rejects(planAlert(post, api, async (url, init) => {
    calls.push([url, init.redirect]);
    return Response.redirect("https://other.example.test/", 307);
  }), /not accepted/);
  assert.deepEqual(calls, [["https://api.resend.com/emails", "manual"]]);
});

test("other failures and misrouted requests cannot send an upgrade email", async () => {
  let calls = 0;
  const send = async () => { calls++; };
  for (const patch of [{ teamId: randomUUID() }, { keepGoing: { mode: "wallet" } }, { startWindowFull: null },
    { startWindowFull: {} }, { startWindowFull: { window: "day", paidBy: "invoice" } }]) {
    const boat = async () => JSON.stringify({ ...full, ...patch });
    await assert.rejects(start(supervisedBoat(boat, guard, allocation, window, send)));
  }
  const url = "http://boat-alert.invalid/limit";
  const post = new Request(url, { method: "POST" });
  for (const patch of [{ ROLE: "boat-worker" }, { INVITE_ONLY: false }, { MAIL_TOKEN: "" },
    { BOAT_ALERT_EMAIL: "a@example.test,b@example.test" }]) {
    assert.equal((await planAlert(post, { ...api, ...patch }, send)).status, 403);
  }
  for (const req of [new Request(url), new Request("https://cloud.example.test/limit", { method: "POST" })]) {
    assert.equal((await planAlert(req, api, send)).status, 403);
  }
  assert.equal(calls, 0);
});
