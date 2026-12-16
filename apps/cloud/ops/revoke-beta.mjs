import { createHmac } from "node:crypto";
import { database } from "../database.mjs";
import { lockHostedTables, maintenanceConfig, verifyDeletionPaths } from "../hostedMaintenance.mjs";
import { Refusal, requireThat } from "../plans.mjs";
import { preflight } from "../splitDeployment.mjs";
import { verifyRole } from "../splitRoles.mjs";
import { hash } from "../store.mjs";

const local = ["cloud_mode", "split_manifest", "split_runtime", "dispatch_lock", "user", "account", "session",
  "workspaces", "members", "member_details", "workspace_log", "split_onboarding_codes", "split_setup_tickets",
  "split_checkout_tickets", "api_keys"];

async function signInOnly(store, config, pins) {
  await verifyRole(store, config);
  await lockHostedTables(store);
  requireThat(!await store.one(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
    AND pid<>pg_backend_pid() AND backend_type IS DISTINCT FROM 'autovacuum worker'`), "Stop all database clients.");
  await verifyDeletionPaths(store);
  const row = await store.one(`SELECT * FROM split_manifest WHERE id=1
    AND EXISTS (SELECT 1 FROM cloud_mode WHERE id=1 AND mode='split-boat')`);
  requireThat(row?.version === 7 && pins === hash(JSON.stringify([row.binding, row.preview_domain, row.version])) &&
    ["dispatch", "worker", "identity", "encryption"].every(key => row[key] === hash(config[key + "Secret"])),
  "Deployment configuration mismatch.");
  requireThat(await store.one(`SELECT 1 FROM split_runtime WHERE id=1 AND owner IS NULL AND expires=0
    AND available_sizes IS NULL AND EXISTS (SELECT 1 FROM dispatch_lock WHERE id=1 AND position=0)`),
  "Stop the fleet before revocation. No dispatch history is supported.");
  const tables = await store.all(`SELECT quote_ident(tablename) AS name FROM pg_tables
    WHERE schemaname='public' AND NOT (tablename=ANY(?::text[]))`, local);
  const downstream = tables.map(({ name }) => `SELECT 1 FROM public.${name}`).join(" UNION ALL ");
  requireThat(downstream && !await store.one(`${downstream}
    UNION ALL SELECT 1 FROM workspaces WHERE owner IS NULL OR customer IS NOT NULL OR checkout IS NOT NULL OR subscription IS NOT NULL
      OR plan IS NOT NULL OR period IS NOT NULL OR expires IS NOT NULL
    UNION ALL SELECT 1 FROM workspace_log WHERE actor='polar'
    UNION ALL SELECT 1 FROM members m JOIN workspaces w ON w.id=m.workspace WHERE m."user" IS DISTINCT FROM w.owner
    UNION ALL SELECT 1 FROM member_details d JOIN workspaces w ON w.id=d.workspace WHERE d.member<>w.owner OR d.role<>'owner'
    UNION ALL SELECT 1 FROM account WHERE "providerId"<>'credential' OR "accountId"<>"userId"
    UNION ALL SELECT 1 FROM split_setup_tickets t JOIN session s ON s.id=t.session WHERE t.used OR t.member<>s."userId"
    UNION ALL SELECT 1 FROM split_checkout_tickets WHERE digest IS NULL OR action<>'checkout'
    UNION ALL SELECT 1 FROM api_keys WHERE "lastUsed" IS NOT NULL OR project IS NOT NULL LIMIT 1`),
  "Only private sign-in workspaces without provider or task history are supported.");
}

export async function revokeBeta(env, action) {
  requireThat(!["ROLE_ENV", "MAIL_TOKEN", "BETA_MODE", "BETA_EMAILS", "BETA_IPS", "ACTIVATE"].some(key => env[key] !== undefined),
    "Use only offline owner settings.");
  const config = maintenanceConfig(env, "migrate", ["WORKER_SECRET", "ENCRYPTION_SECRET", "BETA_REVOKE_ACCOUNT",
    "BETA_REVOKE_CONFIRM"], "Use only offline owner settings.");
  config.workerSecret = env.CARBON_WORKER_SECRET;
  config.encryptionSecret = env.CARBON_ENCRYPTION_SECRET;
  const pins = preflight(config);
  const id = env.CARBON_BETA_REVOKE_ACCOUNT;
  const confirm = env.CARBON_BETA_REVOKE_CONFIRM;
  requireThat(typeof id === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id) &&
    (action === "check" ? confirm === undefined : action === "apply" && confirm === `REVOKE ${config.deployment} ${id}`),
  "Check the exact account and deployment confirmation.");
  const store = database(undefined, config.databaseUrl);
  try {
    return await store.atomic(async () => {
      await signInOnly(store, config, pins);
      const user = await store.one(`SELECT email FROM "user" WHERE id=? AND "emailVerified"=true AND email=lower(email)`, id);
      requireThat(user, "Check the verified account.");
      const recipient = createHmac("sha256", config.identitySecret)
        .update(JSON.stringify(["split-onboarding", user.email])).digest("hex");
      const counts = { action };
      for (const [table, column, value] of [
        ["split_setup_tickets", "member", id], ["split_checkout_tickets", "member", id],
        ["api_keys", "member", id], ["session", '"userId"', id], ["split_onboarding_codes", "recipient", recipient],
      ]) {
        const target = `${table} WHERE ${column}=?`;
        const { count } = await store.one(`SELECT count(*)::int AS count FROM ${target}`, value);
        counts[table] = count;
        if (action === "apply" && count) {
          const result = await store.run(`DELETE FROM ${target}`, value);
          requireThat(result.changes === count && !await store.one(`SELECT 1 FROM ${target}`, value), "Revocation failed.");
        }
      }
      return counts;
    });
  } finally { await store.close(); }
}

if (import.meta.main) {
  try {
    requireThat(process.argv.length === 3, "Use check or apply.");
    console.log(JSON.stringify(await revokeBeta(process.env, process.argv[2])));
  } catch (error) {
    console.error("Revocation failed. Keep services stopped.", error instanceof Refusal ? error.message : "Check the database.");
    process.exitCode = 1;
  }
}
