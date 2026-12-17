import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import pg from "pg";
import { connections } from "./connections.mjs";
import { fixturePolar } from "./fixture-polar.mjs";
import { hostedApi } from "./splitApi.mjs";
import { deployment } from "./splitDeployment.mjs";
import { billingService, verificationMail } from "./splitProviders.mjs";
import { privateWorker } from "./splitWorker.mjs";
import { secret } from "./store.mjs";

const socket = process.env.CARBON_TEST_PG_SOCKET;
const url = "http://127.0.0.1:4719";
const roles = ["api", "worker", "billing"];

async function listen(service) {
  service.server.listen(0, "127.0.0.1");
  await once(service.server, "listening");
  const base = `http://127.0.0.1:${service.server.address().port}`;
  return async (path, body, status, bearer, headers = {}) => {
    const res = await fetch(base + path, {
      method: body ? "POST" : "GET", body: body && (typeof body === "string" ? body : JSON.stringify(body)),
      headers: { origin: url, "content-type": "application/json", ...(bearer && { authorization: `Bearer ${bearer}` }), ...headers },
      signal: AbortSignal.timeout(10000),
    });
    assert.equal(res.status, status, `${path} returned ${res.status}`);
    if (path === "/api/auth/sign-in/email") return res.headers.get("set-auth-token");
    if (res.ok && status !== 204) return res.json();
  };
}

async function verifyOwner(call, mailbox) {
  const email = "verified@example.test", password = secret();
  await call("/api/auth/sign-up/email", { email, password, name: "Owner" }, 404);
  await call("/onboarding/start", { email }, 200);
  const finish = { email, password, code: await mailbox(), name: "Owner" };
  await call("/onboarding/finish", { ...finish, code: secret() }, 400);
  await call("/onboarding/finish", finish, 200);
  await call("/onboarding/finish", finish, 400);
  const session = await call("/api/auth/sign-in/email", { email, password }, 200);
  assert(session);
  await call("/onboarding/workspace", { name: "Team" }, 401);
  const { id } = await call("/onboarding/workspace", { name: "Team" }, 200, session);
  assert.deepEqual(await call("/onboarding/workspace", { name: "Team" }, 200, session), { id });
  const overview = await call("/overview", {}, 200, session);
  assert.equal(overview.workspaces.length, 1);
  assert.equal(overview.workspaces[0].plan, null);
  assert.equal(overview.workspaces[0].owner, true);
  await call("/apiKeyCreate", { workspace: id, scopes: ["usage:read"], name: "Unpaid", days: 1 }, 402, session);
  return { session, workspace: id, member: overview.user.id };
}

test("a v1 rehearsal upgrades offline and verifies the owner through a private mail transport", async t => {
  const dir = await mkdtemp(join(tmpdir(), "verify-"));
  const mailer = join(dir, "sendmail");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(mailer, `#!/bin/sh
test "$1" = -i && test "$2" = -t && test -z "$CARBON_IDENTITY_SECRET" || exit 1
umask 077
cat > "$0.mail"
`, { mode: 0o700 });
  const common = { profile: "rehearsal", file: join(dir, "db"), deployment: "mail-test", url, polar: fixturePolar(url),
    identitySecret: secret(), proofSecret: secret(), dispatchSecret: secret() };
  const config = { ...common, role: "migrate", workerSecret: secret(), encryptionSecret: secret() };
  const old = await deployment(config);
  await old.store.exec(`DROP TABLE split_onboarding_codes; DROP TABLE split_billing_retries;
    UPDATE split_manifest SET version=1`);
  await old.close();
  await assert.rejects(hostedApi({ ...common, role: "api" }), /mismatch/);
  const upgraded = await deployment(config);
  assert.equal((await upgraded.stats()).version, 2);
  await upgraded.close();
  const host = await hostedApi({ ...common, role: "api", mail: verificationMail(mailer) });
  try {
    await verifyOwner(await listen(host), async () => {
      const mail = await readFile(mailer + ".mail", "utf8");
      assert(mail.startsWith("To: verified@example.test\n"));
      return mail.match(/^[\w-]{43}$/m)?.[0];
    });
  } finally { await host.close(); }
});

test("three Postgres logins verify onboarding, sign and refresh entitlements and run tasks without sharing privileges",
  { skip: !socket }, async t => {
    assert(socket.startsWith("/"));
    const name = "roles" + randomUUID().replaceAll("-", "");
    const login = role => `carbon_${name}_${role}`;
    const admin = new pg.Client({ database: "postgres", host: socket });
    await admin.connect();
    const services = [];
    t.after(async () => {
      for (const service of services.reverse()) await service.close();
      await admin.query(`DROP DATABASE IF EXISTS ${name}`);
      for (const role of roles) await admin.query(`DROP ROLE IF EXISTS ${login(role)}`);
      await admin.end();
    });
    await admin.query("CREATE DATABASE " + name);
    for (const role of roles) await admin.query(`CREATE ROLE ${login(role)} LOGIN NOINHERIT`);
    const db = role => `postgres:///${name}?host=${encodeURIComponent(socket)}` + (role ? `&user=${login(role)}` : "");
    const polar = fixturePolar(url);
    const keys = generateKeyPairSync("ed25519");
    const publicKey = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64");
    const privateKey = keys.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
    const config = { profile: "isolated", deployment: name, url, polar: { products: polar.products }, proofKeys: { publicKey } };
    const dispatchSecret = secret(), identitySecret = secret(), workerSecret = secret(), encryptionSecret = secret();
    const mailbox = [];
    const apiConfig = { ...config, role: "api", databaseUrl: db("api"), dispatchSecret, identitySecret, mail: m => mailbox.push(m) };
    const workerConfig = { ...config, role: "worker", databaseUrl: db("worker"), dispatchSecret, workerSecret, encryptionSecret, manual: true };
    const billingConfig = { ...config, role: "billing", databaseUrl: db("billing"), proofKeys: { publicKey, privateKey }, polar };
    const migration = { ...config, role: "migrate", databaseUrl: db(), identitySecret, dispatchSecret, workerSecret, encryptionSecret };
    const owner = await deployment(migration);
    services.push(owner);
    for (const role of roles) {
      const user = new pg.Client({ connectionString: db(role) });
      await user.connect();
      try {
        const denied = {
          worker: [`SELECT * FROM session`, "SELECT password FROM account", "SELECT digest FROM api_keys",
            `UPDATE "user" SET "emailVerified"=true`, "UPDATE api_keys SET scopes='[]'", "INSERT INTO dispatch_jobs DEFAULT VALUES",
            "DELETE FROM members", "SELECT * FROM split_onboarding_codes"],
          api: ["SELECT ciphertext FROM provider_connections", "UPDATE split_runtime SET expires=0",
            "UPDATE dispatch_jobs SET state='claimed'", "INSERT INTO machines DEFAULT VALUES", "DELETE FROM usage"],
          billing: ["SELECT * FROM api_keys", "SELECT * FROM provider_connections", "SELECT * FROM dispatch_jobs", "SELECT * FROM session"],
        };
        for (const sql of ["UPDATE split_manifest SET version=0", "CREATE TABLE forbidden(id int)", ...denied[role],
          ...role === "billing" ? [] : ["UPDATE workspaces SET plan='max'", "DELETE FROM split_entitlements"]]) {
          await assert.rejects(user.query(sql), { code: "42501" });
        }
      } finally { await user.end(); }
    }
    await assert.rejects(deployment({ ...workerConfig, databaseUrl: db() }), /role mismatch/);
    await assert.rejects(deployment({ ...workerConfig, databaseUrl: db("api") }), /role mismatch/);
    await assert.rejects(deployment({ ...workerConfig, proofKeys: billingConfig.proofKeys }), /signing credentials/);
    await owner.store.exec(`GRANT SELECT ON account TO ${login("worker")}`);
    await assert.rejects(deployment(workerConfig), /Unexpected database privileges/);
    await owner.store.exec(`REVOKE SELECT ON account FROM ${login("worker")}`);
    await owner.store.exec(`REVOKE INSERT ON usage FROM ${login("worker")}`);
    await assert.rejects(deployment(workerConfig), /Unexpected database privileges/);
    await owner.store.exec(`GRANT INSERT ON usage TO ${login("worker")}`);
    await owner.store.exec("CREATE POLICY accidental ON grants FOR DELETE USING (true)");
    await assert.rejects(deployment(workerConfig), /Unexpected row security/);
    await owner.store.exec("DROP POLICY accidental ON grants");
    const host = await hostedApi(apiConfig);
    services.push(host);
    const call = await listen(host);
    const { member, session, workspace } = await verifyOwner(call, () => mailbox[0].code);
    const customer = { external_id: workspace, id: randomUUID(), active_subscriptions: [{
      id: randomUUID(), product_id: polar.products[0], amount: 1500, currency: "usd", status: "active",
      recurring_interval: "month", current_period_start: new Date(Date.now() - 86400000).toISOString(),
      current_period_end: new Date(Date.now() + 28 * 86400000).toISOString(),
    }] };
    polar.customers.set(workspace, customer);
    const billing = await billingService(billingConfig);
    services.push(billing);
    const receive = await listen(billing);
    const event = polar.signed(customer);
    await call("/polar", event.body, 403, null, event.headers);
    await receive("/polar", event.body, 204, null, event.headers);
    await receive("/polar", event.body, 409, null, event.headers);
    const project = randomUUID();
    await owner.store.run("INSERT INTO projects VALUES(?,?,?,'','private')", project, workspace, member);
    const model = await (await connections(owner.store, encryptionSecret)).save(member, "anthropic", "sk-ant-api-" + secret());
    const { token } = await call("/apiKeyCreate", { workspace, project, scopes: ["tasks:create","tasks:reply","usage:read"],
      name: "Verified", days: 7, dailyLimit: 3, harness: "claude_code", modelProvider: "anthropic", size: "small",
      consent: { model, github: null, weight: 1, copy: null, branch: "", setup: 0 } }, 200, session);
    const body = { requestId: randomUUID(), prompt: "Check the isolated guest" };
    await call("/api/v1/tasks", body, 202, token);
    const sent = [], removed = [];
    let revoke;
    const worker = await privateWorker(workerConfig, {
      simulated: true, requiresModel: true,
      async start(m, repo, deadline, key, save) {
        await save(m.id);
        await revoke?.();
        const session = randomUUID();
        await m.beforeInitialSend(session);
        sent.push(m.id);
        return session;
      },
      async chat(m) { await m.beforeReply(); sent.push(m.id); return {}; },
      async stop(m, remove) { if (remove) removed.push(m.id); },
    });
    services.push(worker);
    await worker.drain();
    const result = await call("/api/v1/requests/" + body.requestId, null, 200, token);
    assert.equal(result.status, 201);
    await call(`/api/v1/tasks/${result.taskId}/replies`, { ...body, requestId: randomUUID() }, 202, token);
    await worker.drain();
    assert.deepEqual(sent, [result.taskId, result.taskId]);
    assert((await call("/api/v1/usage", null, 200, token)).reserved > 0);
    const user = new pg.Client({ connectionString: db("worker") });
    await user.connect();
    try {
      await owner.store.run(`INSERT INTO grants VALUES(?,?)`, project, member);
      await user.query(`INSERT INTO machines(id,workspace,creator,name,project,audience,kind,size,weight,state,created)
        VALUES($1,$2,$3,'collision',$1,'private','task','small',1,'deleted',0)`, [project, workspace, member]);
      assert.equal((await user.query("DELETE FROM grants WHERE resource=$1", [project])).rowCount, 0);
      assert.equal((await user.query("DELETE FROM api_writes WHERE accepted=1")).rowCount, 0);
      assert.equal((await user.query("UPDATE api_writes SET accepted=0 WHERE accepted=1")).rowCount, 0);
      await assert.rejects(user.query("INSERT INTO project_config VALUES($1,$2,'data')", [project, member]), { code: "42501" });
    } finally { await user.end(); }
    const limited = await call("/apiKeyCreate", { workspace, project, scopes: ["tasks:create"],
      name: "Revoked", days: 1, dailyLimit: 1, harness: "claude_code", modelProvider: "anthropic", size: "small",
      consent: { model, github: null, weight: 1, copy: null, branch: "", setup: 0 } }, 200, session);
    revoke = () => call("/apiKeyRevoke", { workspace, id: limited.key.id }, 200, session);
    await call("/api/v1/tasks", { ...body, requestId: randomUUID() }, 202, limited.token);
    await worker.drain();
    assert.equal(removed.length, 1);
    assert.equal((await owner.store.one("SELECT state FROM machines WHERE id=?", removed[0])).state, "deleted");
    assert.deepEqual(sent, [result.taskId, result.taskId]);
    const signer = await deployment(billingConfig);
    services.push(signer);
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    t.mock.timers.tick(13 * 3600000);
    assert.equal(await signer.billing.refresh(), 1);
    await call("/api/v1/usage", null, 200, token);
    customer.active_subscriptions = [];
    t.mock.timers.tick(13 * 3600000);
    assert.equal(await signer.billing.refresh(), 1);
    await call("/api/v1/usage", null, 402, token);
    t.mock.timers.reset();
    await worker.maintain();
    assert.equal((await owner.stats()).activeMachines, 0);
  });
