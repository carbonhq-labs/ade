import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { accountRemoval } from "./accountRemoval.mjs";
import { checkCleanup } from "./accountRemovalEvidence.mjs";
import { database } from "./database.mjs";
import { hostedFixture } from "./fixture-hosted.mjs";
import { plans, now } from "./plans.mjs";
import { deployment, preflight } from "./splitDeployment.mjs";
import { secret } from "./store.mjs";

const keys = generateKeyPairSync("ed25519");
const cleanupKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const signed = (scope, inventory) => {
  const statement = { purpose: "carbon/hosted-account-removal/v1", ...scope,
    billingClosed: true, disksDeleted: true, credentialsRevoked: true, inventory };
  return { statement, signature: sign(null, Buffer.from(JSON.stringify(statement)), keys.privateKey).toString("hex") };
};

test("cleanup requires a separate signer, exact scope and a complete independently reconciled fleet", () => {
  const scope = { deployment: "drill", account: randomUUID() };
  const fleet = [
    { id: randomUUID(), provider: "bx_target", owned: true, state: "stopped" },
    { id: randomUUID(), provider: "bx_other", owned: false, state: "stopped" },
    { id: randomUUID(), provider: null, owned: true, state: "deleted" },
  ];
  const item = { id: "bx_other", machine: fleet[1].id, state: "stopped" };
  const snapshot = { deployment: "drill", complete: true, capturedAt: 900, items: [item] };
  const check = (input, billingKey) => checkCleanup(cleanupKey, billingKey, input, scope, fleet, 1000, 890);
  const ok = signed(scope, snapshot);
  check(ok);
  assert.throws(() => check(undefined));
  assert.throws(() => check(ok, cleanupKey));
  assert.throws(() => check({ ...ok, signature: "0".repeat(128) }));
  assert.throws(() => check(signed({ ...scope, account: randomUUID() }, snapshot)));
  for (const change of [{ complete: false }, { deployment: "another" }, { capturedAt: 889 }, { capturedAt: 890 }, { capturedAt: 1001 },
    { items: [] }, { items: [item, item] }, { items: [{ ...item, machine: fleet[2].id }] },
    { items: [item, { id: "bx_target", machine: fleet[0].id, state: "stopped" }] },
    { items: [item, { id: "bx_lost", machine: null, state: "running" }] }]) {
    assert.throws(() => check(signed(scope, { ...snapshot, ...change })));
  }
});

async function fixture(t) {
  let code, session;
  const f = await hostedFixture({ mail: message => { code = message.code; },
    delivery: { createGuest: async () => ({ async close() {} }) } });
  t.after(f.close);
  async function post(path, data, token = session) {
    const response = await fetch((path === "provision" ? f.setup : f.api) + "/" + path, {
      method: "POST", headers: { "content-type": "application/json", origin: "tauri://localhost",
        ...token && { authorization: "Bearer " + token } }, body: JSON.stringify(data) });
    assert.equal(response.status, 200, path);
    if (path === "api/auth/sign-in/email") session = response.headers.get("set-auth-token");
    return response.json();
  }
  async function enroll(email, name) {
    session = null;
    const login = { email, password: secret() };
    await post("onboarding/start", { email });
    await post("onboarding/finish", { ...login, code, name });
    await post("api/auth/sign-in/email", login);
    const { id } = await post("onboarding/workspace", { name });
    const { user } = await post("overview", {});
    return { account: user.id, email, workspaces: [{ id, name }] };
  }
  const other = await enroll("other@example.test", "Keep");
  const request = await enroll("owner@example.test", "Remove");
  const { account, workspaces: [{ id: workspace }] } = request;
  const { url } = await post("checkout", { workspace, plan: "plus" });
  assert.equal((await fetch(f.billing + new URL(url).pathname, { redirect: "manual" })).status, 303);
  async function deliver(event) {
    assert.equal((await fetch(f.billing + "/polar", { method: "POST", ...event })).status, 204);
  }
  await deliver(f.polar.pay(workspace));
  const { ticket } = await post("onboarding/setup", { workspace });
  await post("apiKeyCreate", { workspace, scopes: ["usage:read"], name: "Balance", days: 1 });
  const { id: project } = await post("provision", { repo: "studio/demo", github: secret(),
    anthropic: "sk-ant-api-" + secret(), initialize: "", variables: {} }, ticket);
  const { versions } = await post("overview", {});
  const customer = f.polar.customers.get(workspace);
  customer.active_subscriptions = [];
  customer.deleted_at = new Date().toISOString();
  await deliver(f.polar.signed(workspace, "customer.deleted"));
  const { store } = f.owner;
  const machine = randomUUID();
  await store.run(`INSERT INTO machines(id,workspace,creator,name,project,kind,size,weight,state,created,audience,provider)
    VALUES(?,?,?,'Task',?,'task','small',1,'stopped',?,'private','bx_fixture')`, machine, workspace, account, project, now());
  await store.run("INSERT INTO split_chats VALUES(?,?)", machine, Buffer.from("fixture"));
  await store.run(`INSERT INTO dispatch_jobs(id,workspace,member,issuer,request,action,digest,position,created,deadline,
    state,status,task,finished) VALUES('done',?,?,'desktop','done','create','test',2,1,2,'succeeded',201,?,2)`,
  workspace, account, machine);
  await store.run("INSERT INTO dispatch_audit VALUES('done',1,'succeeded',2,'worker',201)");
  await store.run("INSERT INTO api_writes VALUES(?,?,'done','desktop','test',1,?,1)", workspace, account, machine);
  await store.run(`INSERT INTO usage(machine,workspace,period,started,"end",weight) VALUES(?,?,1,1,2,1)`, machine, workspace);
  await store.run("INSERT INTO github_receipts VALUES('replay',1)");
  const { deployment: name, proofKeys, organizationId, previewDomain, polar, identitySecret, dispatchSecret } = f.apiConfig;
  const config = { role: "status", delivery: true, profile: "boat", url: f.url, deployment: name,
    databaseUrl: f.db(), identitySecret, dispatchSecret, proofKeys, organizationId, previewDomain, polar };
  const scope = { deployment: name, database: name, pins: preflight(config), account,
    workspaces: [{ id: workspace, customer: customer.id }], disks: [{ id: machine, provider: "bx_fixture" }],
    credentials: ["anthropic", "github"].map(provider => ({ provider, version: versions[provider] })) };
  const beforeStop = now();
  await f.stop();
  await wait(1000 - Date.now() % 1000 + 10);
  const inventory = { deployment: name, complete: true, capturedAt: now(), items: [] };
  const input = { action: "remove", confirm: `REMOVE ${name} ${account}`, cleanupKey, request, evidence: signed(scope, inventory) };
  async function db(fn) {
    const conn = database(null, config.databaseUrl);
    try { return await fn(conn); } finally { await conn.close(); }
  }
  return { config, db, input, other, workspace, machine, account, beforeStop };
}

test("offline v7 deletion refuses unsafe state and removes only the verified private account", {
  skip: !process.env.CARBON_TEST_PG_SOCKET,
}, async t => {
  const { config, db, input, other, workspace, machine, account } = await fixture(t);
  const remove = overrides => accountRemoval(config, { ...input, ...overrides });
  await assert.rejects(deployment({ ...config, role: "erase" }), /disk cleanup/);
  await assert.rejects(accountRemoval({ ...config, identitySecret: secret() }, input), /identity pins/);
  await assert.rejects(remove({ confirm: account }), /exact account/);
  await assert.rejects(remove({ request: { ...input.request, workspaces: [] } }), /exact account/);
  await assert.rejects(remove({ request: { ...input.request, email: other.email } }), /exact account/);
  await assert.rejects(remove({ evidence: undefined }), /independent/);
  await db(async conn => {
    await conn.one("SELECT 1");
    await assert.rejects(remove(), /other database clients/);
  });
  const change = (sql, ...values) => db(c => c.run(sql, ...values));
  async function blocked(pattern, sql, undo, ...values) {
    await change(sql, ...values);
    await assert.rejects(remove(), pattern);
    await change(undo);
  }
  await blocked(/worker/, "UPDATE split_runtime SET expires=1", "UPDATE split_runtime SET expires=0");
  await blocked(/configuration mismatch/, "UPDATE split_manifest SET version=6", "UPDATE split_manifest SET version=7");
  await blocked(/Unexpected schema/, "CREATE TABLE linked_workspace(workspace TEXT REFERENCES workspaces ON DELETE CASCADE)",
    "DROP TABLE linked_workspace");
  await blocked(/shared/, "INSERT INTO members VALUES(?,?)", `DELETE FROM members WHERE "user"<>(SELECT owner FROM workspaces WHERE id=workspace)`,
    workspace, other.account);
  await blocked(/shared/, `INSERT INTO task_events(machine,source,kind,created,actor,private) VALUES(?,'other','message',1,?,0)`,
    "DELETE FROM task_events", machine, other.account);
  await blocked(/shared/, "INSERT INTO hosted_handoffs VALUES(?,'grant',?,'v','v')", "DELETE FROM hosted_handoffs", machine, other.account);
  await blocked(/shared/, "UPDATE projects SET audience='workspace'", "UPDATE projects SET audience='private'");
  await blocked(/billing/, "UPDATE workspaces SET checkout='open' WHERE id=?", "UPDATE workspaces SET checkout=NULL", workspace);
  await blocked(/billing/, "INSERT INTO split_billing_retries VALUES(?,'plan',1,1,'proof')", "DELETE FROM split_billing_retries", workspace);
  await blocked(/customer deletion/, "UPDATE split_deleted_customers SET digest='x' || digest",
    "UPDATE split_deleted_customers SET digest=substr(digest,2)");
  await blocked(/external links/, "INSERT INTO port_previews VALUES('preview',?,3000,1)", "DELETE FROM port_previews", machine);
  await blocked(/external links/, `INSERT INTO task_delivery(machine,repo,pr,head,held,revision,data)
    VALUES(?,'studio/demo',1,'head',1,1,'test')`, "DELETE FROM task_delivery", machine);
  await blocked(/Drain/, "INSERT INTO pending_prompts VALUES('p',?,NULL,'uncertain','test',1,'task')", "DELETE FROM pending_prompts", machine);
  await blocked(/Drain/, `INSERT INTO dispatch_jobs(id,workspace,member,issuer,request,action,digest,position,created,deadline)
    VALUES('job',?,?,'test','request','create','test',1,1,2)`, "DELETE FROM dispatch_jobs WHERE id='job'", workspace, account);
  await blocked(/Drain/, "UPDATE api_writes SET accepted=0", "UPDATE api_writes SET accepted=1");
  await blocked(/Drain/, `UPDATE usage SET "end"=?`, `UPDATE usage SET "end"=2`, now() + 120);
  await blocked(/Drain/, `INSERT INTO machine_leases(machine,period,heartbeat,activity,working) VALUES(?,1,1,1,1)`,
    "DELETE FROM machine_leases", machine);
  await change(`ALTER TABLE "user" ADD COLUMN dependent TEXT REFERENCES "user"`);
  await change(`UPDATE "user" SET dependent=? WHERE id=?`, account, other.account);
  await assert.rejects(remove(), { code: "23503" });
  await db(async c => {
    assert.ok(await c.one("SELECT 1 FROM split_chats WHERE machine=?", machine));
    assert.ok(await c.one("SELECT 1 FROM dispatch_audit WHERE job='done'"));
    assert.ok(await c.one("SELECT 1 FROM api_keys WHERE member=?", account));
  });
  await change(`ALTER TABLE "user" DROP COLUMN dependent`);
  const summary = { workspaces: 1, machines: 1, credentials: 2 };
  assert.deepEqual(await remove({ action: "check", confirm: undefined }), { action: "check", ...summary });
  const guards = () => db(async c => Promise.all(["split_billing_receipts", "split_deleted_customers", "github_receipts"]
    .map(table => c.all(`SELECT * FROM ${table} ORDER BY 1`))));
  const before = await guards();
  assert.deepEqual(before.map(rows => rows.length), [2, 1, 1]);
  const dir = await mkdtemp("/tmp/carbon-account-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, PGPORT: process.env.PGPORT ?? "5432", PGUSER: process.env.PGUSER ?? process.env.USER,
    CARBON_SPLIT_PROFILE: "boat", CARBON_BOAT_DELIVERY: "1", CARBON_SPLIT_NAME: config.deployment,
    CARBON_SPLIT_URL: config.url, CARBON_SPLIT_DATABASE_URL: config.databaseUrl,
    CARBON_IDENTITY_SECRET: config.identitySecret, CARBON_DISPATCH_SECRET: config.dispatchSecret,
    CARBON_BOAT_POLAR_ORGANIZATION: config.organizationId, CARBON_BOAT_PREVIEW_DOMAIN: config.previewDomain,
    CARBON_BOAT_PROOF_PUBLIC_KEY: config.proofKeys.publicKey, CARBON_REMOVE_PUBLIC_KEY: cleanupKey,
    CARBON_REMOVE_REQUEST: dir + "/request", CARBON_REMOVE_EVIDENCE: dir + "/evidence", CARBON_REMOVE_CONFIRM: input.confirm };
  plans.forEach((plan, i) => { env[`CARBON_BOAT_${plan.id.toUpperCase()}_PRODUCT`] = config.polar.products[i]; });
  await writeFile(env.CARBON_REMOVE_REQUEST, JSON.stringify(input.request));
  await writeFile(env.CARBON_REMOVE_EVIDENCE, JSON.stringify(input.evidence));
  const denied = spawnSync(process.execPath, ["remove-hosted-account.mjs", "remove"], {
    env: { ...env, CARBON_BOAT_APPROVE: config.deployment }, encoding: "utf8" });
  assert.equal(denied.status, 1);
  assert.equal(denied.stdout, "");
  assert.equal(denied.stderr.trim(), "Use a clean offline owner environment.");
  const output = execFileSync(process.execPath, ["remove-hosted-account.mjs", "remove"], { env, encoding: "utf8" });
  assert.deepEqual(JSON.parse(output), { action: "remove", ...summary });
  await assert.rejects(remove(), /exact account/);
  assert.deepEqual(await guards(), before);
  await db(async c => {
    for (const table of ["provider_connections", "machines", "usage", "projects", "project_config", "split_chats",
      "split_setup_tickets", "split_checkout_tickets", "workspace_log", "api_keys", "api_writes", "dispatch_jobs", "dispatch_audit"]) {
      assert.equal(await c.one(`SELECT 1 FROM ${table}`), undefined, table);
    }
    assert.deepEqual(await c.all(`SELECT id FROM "user"`), [{ id: other.account }]);
    assert.deepEqual(await c.all("SELECT id,name FROM workspaces"), other.workspaces);
    for (const table of ["session", "account"]) assert.deepEqual(await c.all(`SELECT "userId" FROM ${table}`), [{ userId: other.account }]);
    assert.equal((await c.all("SELECT 1 FROM split_onboarding_codes")).length, 1);
  });
});

test("account removal refuses extra or missing cascades even on known tables", {
  skip: !process.env.CARBON_TEST_PG_SOCKET,
}, async t => {
  const { config, db, input, other, account, machine, beforeStop } = await fixture(t);
  const { inventory } = input.evidence.statement;
  const stale = signed(input.evidence.statement, { ...inventory, capturedAt: beforeStop });
  await assert.rejects(accountRemoval(config, { ...input, evidence: stale }), /after shutdown/);
  await db(async c => {
    await c.run(`ALTER TABLE session ADD COLUMN referrer TEXT REFERENCES "user" ON DELETE CASCADE`);
    await c.run(`UPDATE session SET referrer=? WHERE "userId"=?`, account, other.account);
  });
  await assert.rejects(accountRemoval(config, input), /deletion paths/);
  await db(async c => {
    assert.ok(await c.one(`SELECT 1 FROM session WHERE "userId"=? AND referrer=?`, other.account, account));
    await c.run("ALTER TABLE session DROP COLUMN referrer");
    await c.run("ALTER TABLE split_chats DROP CONSTRAINT split_chats_machine_fkey");
  });
  await assert.rejects(accountRemoval(config, input), /deletion paths/);
  await db(async c => {
    assert.ok(await c.one(`SELECT 1 FROM "user" WHERE id=?`, account));
    assert.ok(await c.one("SELECT 1 FROM split_chats WHERE machine=?", machine));
  });
});
