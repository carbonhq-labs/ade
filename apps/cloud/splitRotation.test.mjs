import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { connections } from "./connections.mjs";
import { database } from "./database.mjs";
import { hostedFixture } from "./fixture-hosted.mjs";
import { leases } from "./leases.mjs";
import { projectConfig } from "./projectConfig.mjs";
import { hostedApi } from "./splitApi.mjs";
import { deployment } from "./splitDeployment.mjs";
import { rotate } from "./splitRotation.mjs";
import { privateBoatWorker } from "./splitWorker.mjs";
import { hash, secret } from "./store.mjs";

const postgres = { skip: !process.env.CARBON_TEST_PG_SOCKET };

function command(env, mode) {
  return spawnSync(process.execPath, ["splitRotation.mjs", mode], { encoding: "utf8",
    env: { ...env, PGPORT: process.env.PGPORT, PGUSER: process.env.PGUSER ?? process.env.USER } });
}

test("the offline command never echoes credentials or database errors", () => {
  const result = command({ CARBON_SPLIT_DATABASE_URL: secret(), CARBON_NEXT_DISPATCH_SECRET: secret() }, "apply");
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "Rotation failed. Keep services stopped. Use only offline owner settings.\n");
});

async function fixture(t) {
  let code;
  const f = await hostedFixture({ mail: message => { code = message.code; }, delivery: {},
    createGuest: async () => ({ close() {} }) });
  t.after(f.close);
  const { deployment: name, url, organizationId, polar, proofKeys, previewDomain, identitySecret, dispatchSecret } = f.apiConfig;
  const env = {
    CARBON_SPLIT_PROFILE: "boat", CARBON_SPLIT_NAME: name, CARBON_SPLIT_URL: url, CARBON_SPLIT_DATABASE_URL: f.db(),
    CARBON_BOAT_DELIVERY: "1", CARBON_BOAT_PREVIEW_DOMAIN: previewDomain, CARBON_BOAT_POLAR_ORGANIZATION: organizationId,
    CARBON_BOAT_PROOF_PUBLIC_KEY: proofKeys.publicKey, CARBON_BOAT_PLUS_PRODUCT: polar.products[0],
    CARBON_BOAT_PRO_PRODUCT: polar.products[1], CARBON_BOAT_MAX_PRODUCT: polar.products[2],
    CARBON_DISPATCH_SECRET: dispatchSecret, CARBON_WORKER_SECRET: f.workerConfig.workerSecret,
    CARBON_IDENTITY_SECRET: identitySecret, CARBON_ENCRYPTION_SECRET: f.workerConfig.encryptionSecret,
    CARBON_NEXT_IDENTITY_SECRET: secret(), CARBON_ROTATE_CONFIRM: name,
  };
  const owner = async fn => {
    const store = database(undefined, f.db());
    try { return await fn(store); }
    finally { await store.close(); }
  };
  return { f, env, owner, code: () => code };
}

function post(base, path, body, token) {
  return fetch(base + "/" + path, { method: "POST", body: JSON.stringify(body),
    headers: { "content-type": "application/json", origin: "tauri://localhost",
      ...token && { authorization: "Bearer " + token } } });
}

test("v7 rekeys credentials without changing consent or dispatch, revokes sign-in and preserves scoped retries", postgres, async t => {
  const { f, env, owner, code } = await fixture(t);
  env.CARBON_NEXT_ENCRYPTION_SECRET = secret();
  const login = { email: "owner@example.test", password: secret() };
  const signin = "api/auth/sign-in/email";
  assert.equal((await post(f.api, "onboarding/start", { email: login.email })).status, 200);
  assert.equal((await post(f.api, "onboarding/finish", { ...login, code: code(), name: "Sam" })).status, 200);
  const session = (await post(f.api, signin, login)).headers.get("set-auth-token");
  const api = async (path, data) => {
    const reply = await post(f.api, path, data, session);
    assert.equal(reply.status, 200, path);
    return reply.json();
  };
  const { id: workspace } = await api("onboarding/workspace", { name: "Studio" });
  const { url } = await api("checkout", { workspace, plan: "plus" });
  assert.equal((await fetch(f.billing + new URL(url).pathname, { redirect: "manual" })).status, 303);
  assert.equal((await fetch(f.billing + "/polar", { method: "POST", ...f.polar.pay(workspace) })).status, 204);
  const { ticket } = await api("onboarding/setup", { workspace });
  const data = { repo: "studio/demo", variables: { EXAMPLE: secret() }, github: secret(), anthropic: "sk-ant-api-" + secret() };
  const { id: project } = await (await post(f.setup, "provision", data, ticket)).json();
  const { user, versions } = await api("overview", {});
  const { token } = await api("apiKeyCreate", { workspace, project, name: "Test", scopes: ["tasks:create"], days: 1,
    size: "small", dailyLimit: 2, harness: "claude_code", modelProvider: "anthropic",
    consent: { model: versions.anthropic, github: versions.github, weight: 1, setup: 0, copy: null, branch: "main" } });
  const task = { requestId: randomUUID(), prompt: "Inspect the project" };
  const receipt = await (await post(f.api, "api/v1/tasks", task, token)).json();
  assert.equal(receipt.state, "queued");
  await api("portal", { workspace });
  await api("onboarding/setup", { workspace });
  await api("onboarding/start", { email: "other@example.test" });
  const queue = await f.owner.store.all("SELECT * FROM dispatch_jobs");
  const config = await owner(db => projectConfig(db, env.CARBON_ENCRYPTION_SECRET).get(project, user.id));
  await f.stop();

  const checked = command(env, "check");
  assert.equal(checked.status, 0, checked.stderr);
  assert.equal(JSON.parse(checked.stdout).applied, false);
  await owner(async db => {
    assert(await db.one("SELECT 1 FROM session"));
    assert.deepEqual(await projectConfig(db, env.CARBON_ENCRYPTION_SECRET).get(project, user.id), config);
  });
  const result = command(env, "apply");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { deployment: f.apiConfig.deployment, applied: true, identity: true, encryption: true });
  await assert.rejects(rotate(env, "apply"), /mismatch/);
  await assert.rejects(deployment(f.setupConfig), /mismatch/);
  await assert.rejects(deployment(f.apiConfig), /mismatch/);
  await assert.rejects(deployment(f.workerConfig), /mismatch/);
  await owner(async db => {
    for (const table of ["session", "split_setup_tickets", "split_onboarding_codes"]) {
      assert(!await db.one(`SELECT 1 FROM ${table}`));
    }
    assert(!await db.one("SELECT 1 FROM split_checkout_tickets WHERE digest IS NOT NULL"));
    assert.deepEqual(await db.all("SELECT * FROM dispatch_jobs"), queue);
    assert.deepEqual(await projectConfig(db, env.CARBON_NEXT_ENCRYPTION_SECRET).get(project, user.id), config);
    await assert.rejects(projectConfig(db, env.CARBON_ENCRYPTION_SECRET).get(project, user.id));
    const current = await connections(db, env.CARBON_NEXT_ENCRYPTION_SECRET);
    assert.deepEqual(await current.versions(user.id), versions);
    for (const provider of ["github", "anthropic"]) assert.equal(await current.read(user.id, provider, versions[provider]), data[provider]);
    assert.deepEqual(await (await connections(db, env.CARBON_ENCRYPTION_SECRET)).versions(user.id), {});
  });

  const restarted = await hostedApi({ ...f.apiConfig, identitySecret: env.CARBON_NEXT_IDENTITY_SECRET });
  let worker;
  try {
    worker = await privateBoatWorker({ ...f.workerConfig, encryptionSecret: env.CARBON_NEXT_ENCRYPTION_SECRET }, f.transport);
    restarted.server.listen(0, "127.0.0.1");
    await once(restarted.server, "listening");
    const base = "http://127.0.0.1:" + restarted.server.address().port;
    assert.equal((await post(base, "overview", {}, session)).status, 401);
    const fresh = (await post(base, signin, login)).headers.get("set-auth-token");
    assert.equal((await post(base, "overview", {}, fresh)).status, 200);
    assert.deepEqual(await (await post(base, "api/v1/tasks", task, token)).json(), receipt);
    assert.equal((await post(base, "api/v1/tasks", { ...task, prompt: "Different work" }, token)).status, 409);
  } finally {
    await restarted.close();
    await worker?.close();
  }
});

test("v7 refuses live clients, wrong pins, unsafe keys, unclean stops and encryption over compute history", postgres, async t => {
  const { f, env, owner } = await fixture(t);
  const apply = patch => rotate({ ...env, ...patch }, "apply");
  await assert.rejects(apply({}), /database clients/);
  await f.stop();
  for (const patch of [
    { HOG_PERSONAL_API_KEY: secret() }, { PGOPTIONS: "-c search_path=other" },
    { CARBON_SPLIT_DATABASE_URL: f.db() + "&options=unexpected" },
    { CARBON_ROTATE_CONFIRM: "" }, { CARBON_SPLIT_PROFILE: "signin" }, { CARBON_BOAT_DELIVERY: "0" },
    { CARBON_NEXT_WORKER_SECRET: secret() }, { CARBON_NEXT_DISPATCH_SECRET: secret() }, { CARBON_BOAT_APPROVE: env.CARBON_SPLIT_NAME },
    { CARBON_NEXT_IDENTITY_SECRET: env.CARBON_ENCRYPTION_SECRET }, { CARBON_NEXT_IDENTITY_SECRET: "short" },
    { CARBON_NEXT_ENCRYPTION_SECRET: env.CARBON_NEXT_IDENTITY_SECRET }, { CARBON_IDENTITY_SECRET: secret() },
    { CARBON_BOAT_PREVIEW_DOMAIN: "other.preview.test" }, { CARBON_BOAT_POLAR_ORGANIZATION: randomUUID() },
    { CARBON_SPLIT_DATABASE_URL: f.db("worker") }, { CARBON_NEXT_IDENTITY_SECRET: undefined },
  ]) await assert.rejects(apply(patch));
  await owner(db => db.run("UPDATE split_runtime SET owner='stale',expires=1"));
  await assert.rejects(apply({}), /fleet/);
  await owner(async db => {
    await db.run("UPDATE split_runtime SET owner=NULL,expires=0");
    await db.run(`INSERT INTO machines(id,name,audience,kind,size,weight,state,created,provider)
      VALUES('disk','test','private','task','small',1,'running',1,'bx_fixture')`);
  });
  await assert.rejects(apply({}), /fleet/);
  await owner(async db => {
    await db.run("UPDATE machines SET state='stopped'");
    await db.run("INSERT INTO machine_leases(machine,period,heartbeat,activity,working) VALUES('disk',1,1,1,1)");
    await db.run(`INSERT INTO usage(machine,period,started,"end",weight) VALUES('disk',1,1,2147483647,1)`);
  });
  await assert.rejects(apply({}), /fleet/);
  await owner(db => leases(db, {}, env.CARBON_ENCRYPTION_SECRET).release({ id: "disk" }, "Stopped", false));
  await assert.rejects(apply({ CARBON_NEXT_ENCRYPTION_SECRET: secret() }), /pre-compute/);
  await apply({});
  await owner(async db => {
    const row = await db.one("SELECT * FROM split_manifest");
    assert.equal(row.identity, hash(env.CARBON_NEXT_IDENTITY_SECRET));
    assert.equal(row.encryption, hash(env.CARBON_ENCRYPTION_SECRET));
    assert.equal((await db.one("SELECT provider FROM machines")).provider, "bx_fixture");
    assert.equal((await db.one("SELECT reason FROM machine_leases")).reason, "Stopped");
  });
});

test("identity rotation preserves accepted writes, refuses claims and rolls back incomplete revocation", postgres, async t => {
  const { f, env, owner } = await fixture(t);
  const db = f.owner.store;
  await db.run("INSERT INTO workspaces(id,name) VALUES('studio','Studio')");
  await db.run(`INSERT INTO api_writes VALUES('studio','member','request','issuer','digest',1,'machine',1)`);
  const write = await db.one("SELECT * FROM api_writes");
  await db.run(`INSERT INTO dispatch_jobs(id,workspace,member,issuer,request,action,digest,position,created,deadline,state)
    VALUES('job','studio','member','issuer','request','create','digest',1,1,2,'claimed')`);
  await db.run("INSERT INTO login_codes VALUES('code','challenge','token',1)");
  await db.run("CREATE RULE deny_revoke AS ON DELETE TO login_codes DO INSTEAD NOTHING");
  await f.stop();
  await assert.rejects(rotate(env, "apply"), /claims/);
  await owner(db => db.run("UPDATE dispatch_jobs SET state='succeeded',status=201,finished=2,task='machine'"));
  await assert.rejects(rotate(env, "apply"), /Revocation/);
  await owner(db => db.run("DROP RULE deny_revoke ON login_codes"));
  await assert.rejects(rotate({ ...env, CARBON_NEXT_ENCRYPTION_SECRET: secret() }, "apply"), /pre-compute/);
  await rotate(env, "apply");
  await owner(async db => {
    assert.deepEqual(await db.one("SELECT * FROM api_writes"), write);
    assert.equal((await db.one("SELECT state FROM dispatch_jobs")).state, "succeeded");
    assert(!await db.one("SELECT 1 FROM login_codes"));
  });
});

test("revocation cannot cascade into a workspace through a new foreign key", postgres, async t => {
  const { f, env, owner } = await fixture(t);
  const db = f.owner.store;
  await db.run("INSERT INTO login_codes VALUES('code','challenge','token',1)");
  await db.run("ALTER TABLE workspaces ADD COLUMN code TEXT REFERENCES login_codes ON DELETE CASCADE");
  await db.run("INSERT INTO workspaces(id,name,code) VALUES('studio','Studio','code')");
  await f.stop();
  await assert.rejects(rotate(env, "apply"), /deletion paths/);
  await owner(async c => assert.ok(await c.one("SELECT 1 FROM workspaces WHERE id='studio' AND code='code'")));
});

test("corrupt ciphertext rolls back sign-out, earlier rewraps and manifest changes together", postgres, async t => {
  const { f, env, owner } = await fixture(t);
  const db = f.owner.store;
  await db.run(`INSERT INTO "user"(id,name,email,"emailVerified","createdAt","updatedAt")
    VALUES('sam','Sam','sam@example.test',TRUE,now(),now())`);
  await db.run("INSERT INTO login_codes VALUES('code','challenge','token',1)");
  await db.run("INSERT INTO projects VALUES('project',NULL,'sam','studio/demo','private')");
  const key = secret();
  await (await connections(db, env.CARBON_ENCRYPTION_SECRET)).save("sam", "github", key);
  await projectConfig(db, env.CARBON_ENCRYPTION_SECRET).save("project", "sam", { variables: { EXAMPLE: secret() } });
  await db.run("UPDATE project_config SET member='other'");
  await f.stop();
  await assert.rejects(rotate({ ...env, CARBON_NEXT_ENCRYPTION_SECRET: secret() }, "apply"), /authenticate/);
  await owner(async db => {
    assert(await db.one("SELECT 1 FROM login_codes"));
    assert.equal((await db.one("SELECT identity FROM split_manifest")).identity, hash(env.CARBON_IDENTITY_SECRET));
    assert.equal(await (await connections(db, env.CARBON_ENCRYPTION_SECRET)).read("sam", "github"), key);
    await db.run("UPDATE project_config SET member='sam'");
  });
  delete env.CARBON_NEXT_IDENTITY_SECRET;
  env.CARBON_NEXT_ENCRYPTION_SECRET = secret();
  await rotate(env, "apply");
  await owner(async db => {
    assert(await db.one("SELECT 1 FROM login_codes"));
    assert.equal((await db.one("SELECT identity FROM split_manifest")).identity, hash(env.CARBON_IDENTITY_SECRET));
    assert.equal(await (await connections(db, env.CARBON_NEXT_ENCRYPTION_SECRET)).read("sam", "github"), key);
  });
});
