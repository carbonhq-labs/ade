import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { database } from "./database.mjs";
import { Refusal, requireThat } from "./plans.mjs";
import { maintenanceConfig } from "./hostedMaintenance.mjs";
import { preflight } from "./splitDeployment.mjs";
import { verifyRole } from "./splitRoles.mjs";
import { hash } from "./store.mjs";

function settings(env, action) {
  const config = maintenanceConfig(env, "migrate", [
    "WORKER_SECRET", "ENCRYPTION_SECRET", "NEXT_IDENTITY_SECRET", "NEXT_ENCRYPTION_SECRET", "ROTATE_CONFIRM",
  ], "Use only offline owner settings.");
  config.workerSecret = env.CARBON_WORKER_SECRET;
  config.encryptionSecret = env.CARBON_ENCRYPTION_SECRET;
  const pins = preflight(config);
  requireThat(action === "check" || (action === "apply" && env.CARBON_ROTATE_CONFIRM === config.deployment),
    "Confirm the deployment before rotation.");
  const identity = env.CARBON_NEXT_IDENTITY_SECRET, encryption = env.CARBON_NEXT_ENCRYPTION_SECRET;
  const next = [identity, encryption].filter(value => value !== undefined);
  const all = [config.dispatchSecret, config.workerSecret, config.identitySecret, config.encryptionSecret, ...next];
  requireThat(next.length && next.every(value => /^[a-zA-Z0-9_-]{43,128}$/.test(value)) &&
    new Set(all).size === all.length, "Supply fresh, independent rotation secrets.");
  return { config, pins, identity, encryption };
}

async function stopped(store, config, pins) {
  await verifyRole(store, config);
  await store.run("SET LOCAL row_security = off");
  await store.run(`LOCK TABLE cloud_mode, split_manifest, split_runtime, machines, dispatch_jobs, machine_leases, usage,
    account, session, verification, login_codes, split_onboarding_codes, split_setup_tickets, split_checkout_tickets,
    provider_connections, project_config IN ACCESS EXCLUSIVE MODE NOWAIT`);
  requireThat(!await store.one(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
    AND pid<>pg_backend_pid() AND backend_type IS DISTINCT FROM 'autovacuum worker'`), "Stop all database clients.");
  const row = await store.one(`SELECT * FROM split_manifest WHERE id=1
    AND EXISTS (SELECT 1 FROM cloud_mode WHERE id=1 AND mode='split-boat')`);
  requireThat(row?.version === 7 && pins === hash(JSON.stringify([row.binding, row.preview_domain, row.version])) &&
    ["dispatch", "worker", "identity", "encryption"].every(key => row[key] === hash(config[key + "Secret"])),
  "Deployment configuration mismatch.");
  requireThat(await store.one(`SELECT 1 FROM split_runtime WHERE id=1 AND owner IS NULL AND expires=0
    AND NOT EXISTS (SELECT 1 FROM machines WHERE state NOT IN ('stopped','deleted') OR deadline IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM machine_leases WHERE working<>0 OR waiting<>0 OR job<>0 OR extending IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM usage WHERE "end" IS NULL OR "end">extract(epoch FROM now()))
    AND NOT EXISTS (SELECT 1 FROM dispatch_jobs WHERE state='claimed' OR lease IS NOT NULL OR "leaseUntil" IS NOT NULL)`),
  "Stop the fleet and finish outstanding claims.");
}

async function revoke(store, apply) {
  requireThat(!await store.one(`SELECT 1 FROM account WHERE "providerId"<>'credential' LIMIT 1`),
    "Unexpected sign-in provider.");
  if (!apply) return;
  for (const table of ["split_setup_tickets", "session", "verification", "login_codes", "split_onboarding_codes", "split_checkout_tickets"]) {
    const condition = table === "split_checkout_tickets" ? " WHERE digest IS NOT NULL" : "";
    await store.run(`DELETE FROM ${table}${condition}`);
    requireThat(!await store.one(`SELECT 1 FROM ${table}${condition} LIMIT 1`), "Revocation failed.");
  }
}

function rewrap(context, current, replacement, apply) {
  const derive = secret => hkdfSync("sha256", secret, "", `carbon/${context}/v1`, 32);
  const oldKey = derive(current), newKey = derive(replacement);
  return (id, [nonce, tag, data]) => {
    requireThat(nonce.length === 12 && tag.length === 16, "Invalid credential envelope.");
    const aad = Buffer.from(JSON.stringify(id));
    const open = createDecipheriv("aes-256-gcm", oldKey, nonce);
    open.setAAD(aad);
    open.setAuthTag(tag);
    let bytes;
    try { bytes = Buffer.concat([open.update(data), open.final()]); }
    catch { throw new Refusal(409, "Could not authenticate encrypted credentials."); }
    if (!apply) return;
    const iv = context === "provider" ? nonce : randomBytes(12);
    const seal = createCipheriv("aes-256-gcm", newKey, iv);
    seal.setAAD(aad);
    const encrypted = Buffer.concat([seal.update(bytes), seal.final()]);
    return [iv, seal.getAuthTag(), encrypted];
  };
}

async function credentials(store, current, replacement, apply) {
  const unsupported = ["machines", "api_writes", "project_recipes", "review_rounds", "review_findings",
    "pending_prompts", "machine_jobs", "task_delivery", "artifacts", "artifact_requests", "crew_items", "crew_requests"];
  await store.run(`LOCK TABLE ${unsupported.join(",")} IN SHARE MODE NOWAIT`);
  const history = unsupported.map(table => `SELECT 1 FROM ${table}`).join(" UNION ALL ");
  requireThat(!await store.one(history + " LIMIT 1"), "Encryption rotation requires a pre-compute deployment.");
  requireThat(!await store.one("SELECT 1 FROM provider_connections GROUP BY nonce HAVING count(*)>1 LIMIT 1"),
    "Duplicate provider versions.");
  const providerKey = rewrap("provider", current, replacement, apply);
  const projectKey = rewrap("project", current, replacement, apply);
  for (const row of await store.all("SELECT * FROM provider_connections")) {
    const { owner, provider, nonce, tag, ciphertext } = row;
    const sealed = providerKey([owner, provider], [nonce, tag, ciphertext]);
    if (apply) {
      const [, mac, data] = sealed;
      const saved = await store.one(`UPDATE provider_connections SET tag=?,ciphertext=? WHERE owner=? AND provider=?
        RETURNING nonce,tag,ciphertext`, mac, data, owner, provider);
      requireThat(saved?.nonce.equals(nonce) && saved.tag.equals(mac) && saved.ciphertext.equals(data), "Provider rotation failed.");
    }
  }
  for (const { project, member } of await store.all("SELECT project,member FROM project_config")) {
    const row = await store.one("SELECT data FROM project_config WHERE project=? AND member=?", project, member);
    const parts = JSON.parse(row.data);
    requireThat(Array.isArray(parts) && parts.length === 3 &&
      parts.every(part => Buffer.from(part, "base64").toString("base64") === part), "Invalid project envelope.");
    const sealed = projectKey([project, member], parts.map(part => Buffer.from(part, "base64")));
    if (apply) {
      const data = JSON.stringify(sealed.map(part => part.toString("base64")));
      const saved = await store.one("UPDATE project_config SET data=? WHERE project=? AND member=? RETURNING data", data, project, member);
      requireThat(saved?.data === data, "Project rotation failed.");
    }
  }
}

export async function rotate(env, action) {
  const { config, pins, identity, encryption } = settings(env, action);
  const store = database(undefined, config.databaseUrl);
  const apply = action === "apply";
  try {
    await store.atomic(async () => {
      await stopped(store, config, pins);
      if (identity) await revoke(store, apply);
      if (encryption) await credentials(store, config.encryptionSecret, encryption, apply);
      if (apply) {
        const nextIdentity = hash(identity ?? config.identitySecret), nextEncryption = hash(encryption ?? config.encryptionSecret);
        const saved = await store.one("UPDATE split_manifest SET identity=?,encryption=? WHERE id=1 RETURNING identity,encryption",
          nextIdentity, nextEncryption);
        requireThat(saved?.identity === nextIdentity && saved.encryption === nextEncryption, "Manifest rotation failed.");
      }
    });
    return { deployment: config.deployment, applied: apply, identity: !!identity, encryption: !!encryption };
  } finally {
    await store.close();
  }
}

if (import.meta.main) {
  try {
    requireThat(process.argv.length === 3, "Use check or apply.");
    console.log(JSON.stringify(await rotate(process.env, process.argv[2])));
  } catch (error) {
    console.error("Rotation failed. Keep services stopped.", error instanceof Refusal ? error.message : "Check the database and encrypted records.");
    process.exitCode = 1;
  }
}
