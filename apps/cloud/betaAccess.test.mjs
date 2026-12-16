import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import pg from "pg";
import { edge, settings } from "./cloudflare/image/start.mjs";
import { hostedApi } from "./splitApi.mjs";
import { deployment } from "./splitDeployment.mjs";
import { betaInvites } from "./splitOnboarding.mjs";
import { login } from "./splitRoles.mjs";
import { hash, now, secret } from "./store.mjs";

const owner = "owner+beta@example.test";
const removed = "removed@example.test";
const pending = "pending@example.test";
const beta = { profile: "boat", delivery: true, betaMode: "login", betaEmails: owner };

test("beta access requires an explicit hosted stage and distinct exact addresses, never staging pins", () => {
  assert.equal(betaInvites({}), undefined);
  assert.deepEqual(betaInvites({ ...beta, betaEmails: ` ${owner.toUpperCase()}, ${removed} ` }), [owner, removed]);
  for (const patch of [{ profile: "isolated" }, { delivery: false }, { signInEmails: [owner, removed] },
    ...[null, "open", "", undefined].map(betaMode => ({ betaMode })),
    ...[null, undefined, "", "*", "@example.test", `${owner},`, `${owner},${owner.toUpperCase()}`, "a@bad-.test",
      "a@b", "a..b@example.test", "a@example.test\nb@example.test"].map(betaEmails => ({ betaEmails }))]) {
    assert.throws(() => betaInvites({ ...beta, ...patch }));
  }
  const role = { CARBON_SPLIT_PROFILE: "boat", CARBON_BOAT_DELIVERY: "1", CARBON_BOAT_LISTEN_PORT: "4719" };
  const env = { ROLE: "boat-api", ROLE_ENV: JSON.stringify(role), INSTANCE: randomUUID(), MAIL_TOKEN: "re_" + secret(),
    BETA_MODE: "login", BETA_EMAILS: owner };
  assert.deepEqual(settings("service", env), { ROLE: "boat-api", ...role });
  for (const patch of [{ BETA_MODE: undefined }, { BETA_EMAILS: undefined }, { BETA_MODE: "bad" },
    { ROLE_ENV: JSON.stringify({ ...role, BETA_EMAILS: owner }) },
    { ROLE: "boat-setup", MAIL_TOKEN: undefined, ROLE_ENV: JSON.stringify({ ...role, CARBON_BOAT_LISTEN_PORT: "4721" }) }]) {
    assert.throws(() => settings("service", { ...env, ...patch }));
  }
});

const socket = process.env.CARBON_TEST_PG_SOCKET;
test("hosted beta enforces invitations across API restarts and login-only stages on the same v7 database",
  { skip: !socket }, async t => {
    assert(socket.startsWith("/") && !process.env.BOAT_API_KEY);
    const name = "beta" + randomUUID().replaceAll("-", "");
    const roles = ["api", "billing", "worker", "setup"].map(role => login(name, role));
    const admin = new pg.Client({ host: socket, database: "postgres" });
    await admin.connect();
    let service, url, migration;
    t.after(async () => {
      try {
        await service?.close();
        await migration?.close();
        await admin.query(`DROP DATABASE IF EXISTS ${name}`);
        for (const role of roles) await admin.query(`DROP ROLE IF EXISTS ${role}`);
      } finally { await admin.end(); }
    });
    await admin.query(`CREATE DATABASE ${name}`);
    for (const role of roles) await admin.query(`CREATE ROLE ${role} LOGIN NOINHERIT`);
    const db = `postgres:///${name}?host=${encodeURIComponent(socket)}&port=${admin.port}`;
    const common = { profile: "boat", delivery: true, deployment: name, url: "https://cloud.example.test",
      previewDomain: "apps.preview.test", dispatchSecret: secret(), identitySecret: secret(),
      organizationId: randomUUID(), polar: { products: [randomUUID(), randomUUID(), randomUUID()] },
      proofKeys: { publicKey: generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64") } };
    migration = await deployment({ ...common, role: "migrate", databaseUrl: db + "&user=" + encodeURIComponent(admin.user),
      workerSecret: secret(), encryptionSecret: secret() });
    const { store } = migration;
    await store.run("UPDATE split_runtime SET expires=?,available_sizes=ARRAY['small'],publishing=true", now() + 300);
    const inbox = new Map();
    async function start(betaMode, betaEmails) {
      await service?.close();
      service = await hostedApi({ ...common, role: "api", databaseUrl: db + "&user=" + roles[0], approveHosted: name,
        billingUrl: common.url, betaMode, betaEmails, automationEvents: false, mail: ({ email, code }) => inbox.set(email, code) });
      edge(service.server, { ROLE: "boat-api", CARBON_SPLIT_URL: common.url }, randomUUID(), "c".repeat(64));
      service.server.listen(0, "127.0.0.1");
      await once(service.server, "listening");
      url = `http://127.0.0.1:${service.server.address().port}`;
    }
    async function request(path, body, token, status = 200) {
      const response = await fetch(url + "/" + path, { method: body === undefined ? "GET" : "POST",
        headers: { origin: "tauri://localhost", "x-carbon-host": "cloud.example.test", "content-type": "application/json",
          ...token && { authorization: "Bearer " + token } },
        body: typeof body === "string" ? body : JSON.stringify(body) });
      const data = await response.json();
      assert.equal(response.status, status, `${path}: ${response.status} ${data.message ?? ""}`);
      const bearer = response.headers.get("set-auth-token");
      if (status !== 200) assert.equal(bearer, null);
      return { data, bearer };
    }
    const signIn = "api/auth/sign-in/email";
    const password = secret();
    async function enroll(email) {
      await request("onboarding/start", { email: email.toUpperCase() });
      await request("onboarding/finish", { email, code: inbox.get(email), name: "Tester", password });
      const { bearer } = await request(signIn, { email, password });
      assert(bearer);
      return bearer;
    }
    await start("login", [owner, removed, pending].join(","));
    await request("onboarding/start", { email: "owner@example.test" });
    assert.equal(inbox.size, 0);
    assert.deepEqual(await store.all("SELECT recipient FROM split_onboarding_codes"), []);
    const allowed = await enroll(owner);
    const old = await enroll(removed);
    await request("onboarding/start", { email: pending });
    const { data: workspace } = await request("onboarding/workspace", { name: "Private" }, allowed);
    const { data: former } = await request("onboarding/workspace", { name: "Former" }, old);
    const apiKey = "sk-carbon-" + secret();
    await store.run("UPDATE workspaces SET plan='plus',expires=? WHERE id=?", now() + 300, former.id);
    await store.run(`INSERT INTO api_keys(id,digest,workspace,member,name,scopes,created,expires,policy)
      SELECT ?,?,id,owner,'Fixture','["usage:read"]',?,?,'{}' FROM workspaces WHERE id=?`,
      randomUUID(), hash(apiKey), now(), now() + 300, former.id);
    for (const mode of ["login", "billing"]) {
      await start(mode, owner);
      const { data: catalog } = await request("plans");
      const { data: overview } = await request("overview", {}, allowed);
      assert.deepEqual(overview.workspaces.map(w => w.id), [workspace.id]);
      for (const data of [catalog, overview]) {
        assert.deepEqual(data.hosted, { enrollment: true, checkout: false, setup: false });
        assert(!data.privateTasks && !data.compute && !data.apiAccess && !data.delivery && !data.workflows &&
          !data.publishing && !data.portPreviews && !data.automationEvents && !data.checkoutReviews);
        assert.deepEqual(data.plans, []);
        assert.deepEqual(data.sizes, []);
      }
      for (const path of ["checkout", "portal", "polar", "onboarding/setup", "provision", "apiKeyCreate", "desktop/create",
        "workflows/submit", "team/revoke", "api/auth/sign-up/email"]) await request(path, {}, allowed, 404);
      await request("api/v1/usage", undefined, allowed, 404);
    }
    await start("full", owner);
    const { data } = await request("overview", {}, allowed);
    assert(data.hosted.checkout && data.hosted.setup && data.apiAccess && data.delivery && data.sizes.some(s => s.available));
    await request("onboarding/finish", { email: pending, name: "Pending", password, code: inbox.get(pending) }, null, 400);
    await request("overview", {}, old, 401);
    await request("onboarding/workspace", { name: "Removed" }, old, 401);
    await request("api/v1/usage", undefined, apiKey, 403);
    await request(signIn, { email: removed, password }, null, 401);
    await request(signIn, `{"email":"${owner}","email":"${removed}","password":"${password}"}`, null, 401);
    assert.equal((await store.all("SELECT id FROM session")).length, 2);
    await request("api/auth/sign-out", {}, old);
    assert.equal((await store.all("SELECT id FROM session")).length, 1);
    await request("api/auth/sign-out", {}, allowed);
    await request("overview", {}, allowed, 401);
  });
