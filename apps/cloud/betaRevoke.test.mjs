import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { database } from "./database.mjs";
import { hostedFixture } from "./fixture-hosted.mjs";
import { revokeBeta } from "./ops/revoke-beta.mjs";
import { hash, now, secret } from "./store.mjs";

function command(env, action) {
  return spawnSync(process.execPath, ["ops/revoke-beta.mjs", action], { encoding: "utf8",
    env: { ...env, PGPORT: process.env.PGPORT, PGUSER: process.env.PGUSER ?? process.env.USER } });
}

test("revocation never prints credentials or an invalid account", () => {
  const result = command({ CARBON_SPLIT_DATABASE_URL: secret(), CARBON_BETA_REVOKE_ACCOUNT: "private@example.test",
    CARBON_BOAT_APPROVE: secret() }, "apply");
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "Revocation failed. Keep services stopped. Use only offline owner settings.\n");
});

test("offline v7 revocation rejects downstream state and invalidates only one account's local grants",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
    let code;
    const f = await hostedFixture({ delivery: {}, mail: message => { code = message.code; },
      createGuest: async () => ({ close() {} }) });
    t.after(f.close);
    const { deployment, url, polar, proofKeys, organizationId, previewDomain, dispatchSecret, identitySecret } = f.apiConfig;
    const { store } = f.owner;
    async function signup(email) {
      const password = secret();
      let bearer;
      async function post(path, data) {
        const result = await fetch(`${f.api}/${path}`, { method: "POST", body: JSON.stringify(data),
          headers: { origin: "tauri://localhost", "content-type": "application/json",
            ...bearer && { authorization: "Bearer " + bearer } } });
        assert.equal(result.status, 200, path);
        if (path === "api/auth/sign-in/email") bearer = result.headers.get("set-auth-token");
        return result.json();
      }
      await post("onboarding/start", { email });
      await post("onboarding/finish", { email, code, name: "Test", password });
      const { user: { id } } = await post("api/auth/sign-in/email", { email, password });
      const { id: workspace } = await post("onboarding/workspace", { name: "Private" });
      await post("checkout", { workspace, plan: "plus" });
      await store.run(`INSERT INTO split_setup_tickets(digest,workspace,member,session,expires)
        SELECT ?,?,"userId",id,? FROM session WHERE "userId"=?`, hash(secret()), workspace, now() + 120, id);
      await store.run(`INSERT INTO api_keys(id,digest,workspace,member,name,scopes,created,expires,policy)
        VALUES(?,?,?,?,'Fixture','["usage:read"]',?,?,'{}')`, randomUUID(), hash(secret()), workspace, id, now(), now() + 300);
      await store.run("INSERT INTO workspace_log VALUES(?,?,?,?,?)", randomUUID(), workspace, id, "fixture", now());
      return { id, workspace };
    }
    const first = await signup("first@example.test");
    const other = await signup("second@example.test");
    const env = {
      CARBON_SPLIT_PROFILE: "boat", CARBON_SPLIT_NAME: deployment, CARBON_SPLIT_URL: url, CARBON_SPLIT_DATABASE_URL: f.db(),
      CARBON_BOAT_DELIVERY: "1", CARBON_BOAT_PREVIEW_DOMAIN: previewDomain, CARBON_BOAT_POLAR_ORGANIZATION: organizationId,
      CARBON_BOAT_PROOF_PUBLIC_KEY: proofKeys.publicKey, CARBON_BOAT_PLUS_PRODUCT: polar.products[0],
      CARBON_BOAT_PRO_PRODUCT: polar.products[1], CARBON_BOAT_MAX_PRODUCT: polar.products[2],
      CARBON_DISPATCH_SECRET: dispatchSecret, CARBON_WORKER_SECRET: f.workerConfig.workerSecret,
      CARBON_IDENTITY_SECRET: identitySecret, CARBON_ENCRYPTION_SECRET: f.workerConfig.encryptionSecret,
      CARBON_BETA_REVOKE_ACCOUNT: first.id,
    };
    const apply = { ...env, CARBON_BETA_REVOKE_CONFIRM: `REVOKE ${deployment} ${first.id}` };
    await assert.rejects(revokeBeta(apply, "apply"), /database clients/);
    await f.stop();
    async function owner(fn) {
      const db = database(undefined, f.db());
      try { return await fn(db); }
      finally { await db.close(); }
    }
    for (const patch of [{ CARBON_BETA_REVOKE_CONFIRM: undefined }, { CARBON_BETA_REVOKE_ACCOUNT: other.id },
      { BETA_EMAILS: "other@example.test" }, { MAIL_TOKEN: secret() },
      { CARBON_BETA_REVOKE_CONFIRM: `REVOKE other ${first.id}` }, { CARBON_BOAT_APPROVE: deployment },
      { CARBON_IDENTITY_SECRET: secret() }, { CARBON_BOAT_PREVIEW_DOMAIN: "other.example.org" },
      { CARBON_SPLIT_DATABASE_URL: f.db("api") }]) {
      await assert.rejects(revokeBeta({ ...apply, ...patch }, "apply"));
    }
    for (const [set, undo] of [
      ["UPDATE split_runtime SET owner='stale'", "UPDATE split_runtime SET owner=NULL"],
      ["UPDATE workspaces SET customer=id", "UPDATE workspaces SET customer=NULL"],
      ["UPDATE split_setup_tickets SET used=true", "UPDATE split_setup_tickets SET used=false"],
      [`INSERT INTO dispatch_jobs(id,workspace,member,issuer,request,action,digest,position,created,deadline)
        SELECT 'queued',id,owner,'test','request','create','digest',1,0,1 FROM workspaces LIMIT 1`, "DELETE FROM dispatch_jobs"],
      ["INSERT INTO split_billing_receipts VALUES('fixture',0)", "DELETE FROM split_billing_receipts"],
      ["CREATE TABLE unreviewed(id int)", "DROP TABLE unreviewed"],
    ]) {
      await owner(db => db.run(set));
      await assert.rejects(revokeBeta(apply, "apply"));
      await owner(db => db.run(undo));
    }
    const counts = { split_setup_tickets: 1, split_checkout_tickets: 1, api_keys: 1, session: 1, split_onboarding_codes: 1 };
    for (const action of ["check", "apply"]) {
      const result = command(action === "check" ? env : apply, action);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), { action, ...counts });
      await owner(async db => {
        for (const table of Object.keys(counts)) {
          assert.equal((await db.all(`SELECT 1 FROM ${table}`)).length, action === "check" ? 2 : 1);
        }
        for (const table of ["user", "account", "workspaces", "workspace_log", "members"]) {
          assert.equal((await db.all(`SELECT 1 FROM "${table}"`)).length, 2);
        }
      });
    }
    const after = await revokeBeta(env, "check");
    assert(Object.keys(counts).every(table => after[table] === 0));
    assert.deepEqual(await revokeBeta({ ...env, CARBON_BETA_REVOKE_ACCOUNT: other.id }, "check"), { action: "check", ...counts });
  });
