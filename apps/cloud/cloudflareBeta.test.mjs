import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import test from "node:test";
import { betaConfigurations } from "./cloudflare/configure.mjs";
import { environment, RoleProcess } from "./cloudflare/container.mjs";
import edge from "./cloudflare/edge.mjs";

const shared = {
  CARBON_SPLIT_NAME: "beta-test", CARBON_SPLIT_URL: "https://api.example.test", CARBON_SPLIT_PROFILE: "boat",
  CARBON_BOAT_DELIVERY: "1", CARBON_BOAT_PREVIEW_DOMAIN: "previews.other.test",
  CARBON_BOAT_POLAR_ORGANIZATION: randomUUID(), CARBON_BOAT_PLUS_PRODUCT: randomUUID(),
  CARBON_BOAT_PRO_PRODUCT: randomUUID(), CARBON_BOAT_MAX_PRODUCT: randomUUID(),
  CARBON_BOAT_PROOF_PUBLIC_KEY: generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64"),
};
const configs = betaConfigurations(shared, { context: "context", build: "f".repeat(64) });
const ip = "192.0.2.42";

test("beta controllers require a pinned database and propagate invitations only to the API", async () => {
  const target = "db.example.test/beta";
  const settings = {
    CARBON_SPLIT_DATABASE_URL: `postgresql://carbon_beta_test_api:secret@${target}?sslmode=verify-full`,
    CARBON_BOAT_HOSTED_APPROVE: "beta-test", CARBON_IDENTITY_SECRET: randomUUID(), CARBON_DISPATCH_SECRET: randomUUID(),
  };
  const bindings = { ...configs["boat-api"].vars, ROLE_ENV: JSON.stringify(settings), DATABASE_TARGET: target,
    MAIL_TOKEN: randomUUID(), BETA_EMAILS: "invited@example.test", BETA_MODE: "login" };
  const env = await environment(bindings);
  assert.equal(env.BETA_EMAILS, bindings.BETA_EMAILS);
  assert.equal(env.BETA_MODE, "login");
  assert(!env.ROLE_ENV.includes(bindings.BETA_EMAILS));
  for (const patch of [{ BETA_EMAILS: undefined }, { BETA_MODE: undefined }, { BETA_MODE: "open" },
    { BETA_MODE: undefined, BETA_EMAILS: undefined }, { DATABASE_TARGET: undefined },
    { DATABASE_TARGET: "db.example.test/other" }, { DATABASE_TARGET: "other.example.test/beta" }]) {
    assert.equal(await environment({ ...bindings, ...patch }), null);
  }
  const setup = { ...configs["boat-setup"].vars, DATABASE_TARGET: target, ROLE_ENV: JSON.stringify({
    CARBON_SPLIT_DATABASE_URL: settings.CARBON_SPLIT_DATABASE_URL.replace("_api:", "_setup:"),
    CARBON_BOAT_HOSTED_APPROVE: "beta-test", CARBON_ENCRYPTION_SECRET: randomUUID(),
  }) };
  assert(await environment(setup));
  assert.equal(await environment({ ...setup, BETA_EMAILS: bindings.BETA_EMAILS }), null);
  const role = new RoleProcess(null, bindings);
  const request = new Request(shared.CARBON_SPLIT_URL + "/plans", {
    headers: { "x-carbon-host": "api.example.test", "x-carbon-stage": "full" },
  });
  assert.equal((await role.fetch(request)).status, 503);
});

test("login and webhook stages never forward checkout, provisioning, tasks or previews", async () => {
  const calls = [], limits = [];
  const env = { ...configs.edge.vars, BETA_IPS: ip, ACTIVATE: "beta-test" };
  for (const { binding } of configs.edge.services) env[binding] = { fetch(request) {
    calls.push([binding, request.headers.get("x-carbon-stage")]);
    return new Response(null, { status: 204 });
  } };
  for (const { name } of configs.edge.ratelimits) env[name] = { limit({ key }) {
    limits.push([name, key]);
    return { success: true };
  } };
  const send = (path, method = "POST", headers = {}) => edge.fetch(new Request(new URL(path, env.API_ORIGIN), {
    method, headers: { "cf-connecting-ip": ip, "content-type": "application/json", "x-carbon-stage": "full", ...headers },
  }), env).then(r => r.status);
  assert.equal(await send("/plans", "GET"), 503);
  const hook = { "cf-connecting-ip": "198.51.100.9", "webhook-id": "id", "webhook-timestamp": "ts", "webhook-signature": "sig" };
  for (const mode of ["login", "billing"]) {
    env.BETA_MODE = mode;
    const before = calls.length;
    for (const path of ["/checkout", "/portal", "/provision", "/onboarding/setup", "/api/v1/tasks", "/desktop/create",
      "/workflows/submit", "/handoff/" + "a".repeat(43), `https://${"a".repeat(32)}.${env.PREVIEW_DOMAIN}/plans`]) {
      for (const method of ["GET", "OPTIONS", "POST"]) assert.equal(await send(path, method), 404);
    }
    assert.equal(await send("/plans", "GET", hook), 403);
    assert.equal(calls.length, before);
    assert.equal(await send("/plans", "GET"), 204);
    assert.deepEqual(calls.at(-1), ["API", mode]);
    for (const path of ["/onboarding/start", "/onboarding/finish", "/onboarding/workspace", "/api/auth/sign-in/email",
      "/api/auth/sign-out", "/overview"]) {
      assert.equal(await send(path, "OPTIONS"), 204);
      assert.equal(await send(path), 204);
      assert.notEqual(limits.at(-2)[1], limits.at(-1)[1]);
      if (path === "/api/auth/sign-out") assert.notEqual(limits.at(-1)[1], ip);
    }
    assert.equal(await send("/polar", "POST", hook), mode === "login" ? 404 : 204);
    if (mode === "billing") assert.deepEqual(calls.at(-1), ["BILLING", null]);
  }
  const counts = new Map();
  env.AUTH_LIMIT = { limit({ key }) {
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { success: counts.get(key) <= 12 };
  } };
  for (const method of ["OPTIONS", "POST"]) {
    for (let i = 0; i < 12; i++) assert.equal(await send("/onboarding/start", method), 204);
    assert.equal(await send("/onboarding/start", method), 429);
    assert.equal(await send("/api/auth/sign-out", method), 204);
  }
});
