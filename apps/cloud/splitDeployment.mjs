import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { open, hash, now } from "./store.mjs";
import { requireThat } from "./plans.mjs";
import { connections } from "./connections.mjs";
import { polarId } from "./billing.mjs";
import { deleteWorkspaceData, migrateCore } from "./service.mjs";
import { setupBuilds } from "./setupBuilds.mjs";
import { splitBillingSchema, splitBilling } from "./splitBilling.mjs";
import { dispatchSchema, dispatchQueue } from "./dispatchQueue.mjs";
import { installRoles, verifyRole } from "./splitRoles.mjs";
import { onboardingSchema, setupTicketSchema } from "./splitOnboarding.mjs";
import { checkoutSchema, splitCheckout } from "./splitCheckout.mjs";
import { chatSchema, splitChats } from "./splitChats.mjs";
import { fleetReport } from "./splitMonitor.mjs";
import { automations } from "./automations.mjs";
import { teamAccess, teamSchema } from "./splitTeam.mjs";
import { checkPreviewDomain, previewGrantSchema } from "./splitPreviews.mjs";

const schema = `
  CREATE TABLE IF NOT EXISTS split_manifest(
    id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, binding TEXT NOT NULL,
    identity TEXT NOT NULL, worker TEXT NOT NULL, encryption TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS split_runtime(
    id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT, heartbeat INTEGER, expires INTEGER NOT NULL
  );
  INSERT INTO split_runtime(id,expires) VALUES(1,0) ON CONFLICT DO NOTHING;`;

function binding(config, mode) {
  const { profile, deployment, url, polar, dispatchSecret, proofSecret, role, workerSecret, identitySecret, encryptionSecret } = config;
  const boat = profile === "boat";
  const isolated = profile === "isolated" || boat;
  const hosted = boat && !!config.organizationId;
  if (config.signInEmails) {
    requireThat(hosted && config.delivery && ["migrate", "api"].includes(role) && !config.publisher,
      "Sign-in staging has no provider services.", 503);
  }
  const productId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  requireThat(profile === "rehearsal" || isolated, "Production activation is disabled.", 503);
  if (boat) {
    requireThat(role !== "erase", "Boat workspace deletion requires confirmed disk cleanup.", 409);
    if (hosted) requireThat(polarId(config.organizationId), "Pin the live Polar organization.", 503);
    requireThat(role === "api" || !config.mail, "Keep verified email on the API.", 503);
    if (["api","billing","setup"].includes(role)) {
      requireThat(hosted, "Hosted Boat admission is disabled.", 503);
      if (role !== "setup") requireThat(config.billingUrl === url, "Pin the public billing origin.", 503);
      if (role === "api") requireThat(typeof config.mail === "function" && !encryptionSecret && !workerSecret,
        "Configure verified email without worker secrets.", 503);
      if (role === "billing") requireThat(polar.live === true && !polar.demo && polar.organizationId === config.organizationId,
        "Use the pinned live Polar organization.", 503);
      if (role === "setup") requireThat(!workerSecret && !dispatchSecret && !identitySecret && !config.billingUrl,
        "Isolate project setup.", 503);
    } else requireThat(!config.billingUrl, "Keep billing off this role.", 503);
    requireThat(role !== "worker" || !identitySecret, "Keep sign-in credentials off workers.", 503);
    requireThat(typeof url === "string" && url.startsWith("https://") && new URL(url).origin === url,
      "Pin the HTTPS origin of the private deployment.");
  }
  requireThat(["migrate","api","worker","status","erase"].includes(role) ||
    (isolated && ["billing","monitor"].includes(role)) || (hosted && role === "setup"), "Unknown split role.");
  requireThat(/^[a-z0-9][a-z0-9-]{2,62}$/.test(deployment ?? "") &&
    (boat || /^http:\/\/127\.0\.0\.1:[0-9]{1,5}$/.test(url) && new URL(url).origin === url), "Use a named loopback rehearsal.");
  requireThat(polar?.products?.length === 3 && new Set(polar.products).size === 3 &&
    ((!boat && polar.products.every(id => /^test-[a-z]+$/.test(id))) || (isolated && polar.products.every(id => productId.test(id)))),
    "Check the deployment's product IDs.");
  if (role === "monitor") {
    requireThat(!dispatchSecret && !identitySecret && !workerSecret && !encryptionSecret, "Use a separate monitor login.");
  }
  const secrets = isolated ? (["billing","monitor","setup"].includes(role) ? [] : [dispatchSecret]) : [dispatchSecret, proofSecret];
  if (role === "setup") secrets.push(encryptionSecret);
  if (["migrate","erase","api"].includes(role)) secrets.push(identitySecret);
  if (["migrate","erase","worker"].includes(role)) secrets.push(workerSecret, encryptionSecret);
  requireThat(secrets.every(v => typeof v === "string" && v.trim().length >= 32) &&
    new Set(secrets).size === secrets.length, "Use distinct deployment secrets.");
  if (isolated) {
    requireThat(config.databaseUrl && deployment.length <= 45 && !proofSecret, "Use a dedicated Postgres deployment.", 503);
    if (config.billingUrl && !boat) {
      requireThat(/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(config.billingUrl) &&
        new URL(config.billingUrl).origin === config.billingUrl && config.billingUrl !== url, "Use a separate billing origin.", 503);
    }
    const { publicKey, privateKey } = config.proofKeys ?? {};
    requireThat(typeof publicKey === "string", "Use the billing verification key.", 503);
    if (role === "billing") {
      requireThat(!dispatchSecret && !workerSecret && !identitySecret && !encryptionSecret && polar.api && polar.secret && privateKey,
        "Billing needs only its own credentials.", 503);
    } else {
      requireThat(!privateKey && !polar.api && !polar.secret, "Keep signing credentials on billing only.", 503);
    }
    const fields = [mode, deployment, url, polar.products, publicKey];
    if (hosted) fields.push(config.organizationId);
    if (config.signInEmails) fields.push(createHmac("sha256", identitySecret).update(JSON.stringify(config.signInEmails)).digest("hex"));
    return hash(JSON.stringify(fields));
  }
  return createHmac("sha256", dispatchSecret)
    .update(JSON.stringify([mode, deployment, url, polar.products, hash(proofSecret)])).digest("hex");
}

const matches = (a, b) => typeof a === "string" && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function signInConfig(store, { url, identitySecret }) {
  return { database: store.db, baseURL: url, secret: identitySecret, telemetry: { enabled: false },
    emailAndPassword: { enabled: true, disableSignUp: true, requireEmailVerification: true } };
}

async function initialize(store, config, fingerprint, mode) {
  const tables = await store.all(store.postgres
    ? "SELECT tablename AS name FROM pg_tables WHERE schemaname=current_schema()"
    : "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
  if (tables.length === 0) {
    await store.atomic(async () => {
      await store.run("CREATE TABLE cloud_mode(id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL)");
      await store.run("INSERT INTO cloud_mode VALUES(1,?)", mode);
    });
  }
  requireThat((!tables.length || tables.some(t => t.name === "cloud_mode")) &&
    (await store.one("SELECT mode FROM cloud_mode WHERE id=1"))?.mode === mode, "Use a fresh, dedicated split database.", 503);
  await store.exec(schema);
  const identity = hash(config.identitySecret), worker = hash(config.workerSecret), encryption = hash(config.encryptionSecret);
  await store.run(`INSERT INTO split_manifest(id,version,binding,identity,worker,encryption) VALUES(1,0,?,?,?,?) ON CONFLICT DO NOTHING`,
    fingerprint, identity, worker, encryption);
  if (config.profile !== "rehearsal") {
    await store.exec("ALTER TABLE split_manifest ADD COLUMN IF NOT EXISTS dispatch TEXT");
    await store.exec("ALTER TABLE split_manifest ADD COLUMN IF NOT EXISTS billing TEXT");
    await store.run("UPDATE split_manifest SET dispatch=? WHERE id=1 AND version=0 AND dispatch IS NULL", hash(config.dispatchSecret));
  }
}

async function verifyManifest(store, config, fingerprint, version) {
  const manifest = await store.one("SELECT * FROM split_manifest WHERE id=1");
  const { role } = config;
  requireThat(manifest && matches(manifest.binding, fingerprint) &&
    (manifest.version === version || (role === "migrate" && manifest.version >= 0 && manifest.version < version)) &&
    (config.profile !== "isolated" || manifest.version < 3 || !["api","billing","migrate"].includes(role) ||
      manifest.billing === (config.billingUrl ?? null)) &&
    (config.profile === "rehearsal" || ["billing","setup"].includes(role) || matches(manifest.dispatch, hash(config.dispatchSecret))) &&
    (["status","worker","billing","setup"].includes(role) || matches(manifest.identity, hash(config.identitySecret))) &&
    (["status","api","billing","setup"].includes(role) || matches(manifest.worker, hash(config.workerSecret))) &&
    (["status","api","billing"].includes(role) || matches(manifest.encryption, hash(config.encryptionSecret))),
  "Deployment configuration mismatch.", 503);
  return manifest.version;
}

export function preflight(config) {
  requireThat(config.profile === "boat" && config.organizationId && config.delivery === true && !config.file,
    "Use the hosted delivery profile.", 503);
  checkPreviewDomain(config);
  const fingerprint = binding(config, config.signInEmails ? "split-signin" : "split-boat");
  splitBilling(null, config.polar, config.proofKeys, fingerprint);
  return hash(JSON.stringify([fingerprint, config.previewDomain, 7]));
}

export async function deployment(config) {
  requireThat(config.delivery === undefined || typeof config.delivery === "boolean", "Invalid delivery profile.", 503);
  if (config.delivery) config = { ...config, workflows: true };
  const boat = config.profile === "boat";
  const isolated = config.profile === "isolated" || boat;
  const hosted = boat && !!config.organizationId;
  if (boat && ["api","billing","setup"].includes(config.role)) {
    requireThat(hosted && config.approveHosted === config.deployment, "Hosted Boat admission is disabled.", 503);
  }
  requireThat(!config.workflows || hosted, "Queued workflows require hosted Boat.", 503);
  requireThat(!config.delivery || (hosted && config.workflows), "Delivery needs hosted workflows.", 503);
  if (config.delivery) checkPreviewDomain(config);
  requireThat(!config.publisher || (config.delivery && config.role === "worker" && config.approvePublishing === config.deployment),
    "Keep approved publishing on the private worker.", 503);
  const version = config.delivery ? 7 : config.workflows ? 6 : hosted ? 5 : isolated ? 4 : 2;
  const mode = config.signInEmails ? "split-signin" : `split-${config.profile}`;
  const fingerprint = binding(config, mode);
  requireThat(!!config.databaseUrl !== !!config.file, "Choose a dedicated database.");
  const store = open(config.file, config.databaseUrl);
  try {
    if (!store.postgres) await store.exec("PRAGMA busy_timeout=3000");
    store.initializeSchema = config.role === "migrate";
    const billing = splitBilling(store, config.polar, isolated ? config.proofKeys : config.proofSecret, boat ? fingerprint : null);
    if (isolated) await verifyRole(store, config);
    if (store.initializeSchema) await initialize(store, config, fingerprint, mode);
    requireThat((await store.one("SELECT mode FROM cloud_mode WHERE id=1"))?.mode === mode, "Wrong database profile.", 503);
    if (config.role === "monitor") {
      const manifest = await store.one(`SELECT version,binding${config.delivery ? ",preview_domain" : ""} FROM split_manifest WHERE id=1`);
      requireThat(manifest?.version === version && matches(manifest.binding, fingerprint) &&
        (!config.delivery || manifest.preview_domain === config.previewDomain), "Deployment configuration mismatch.", 503);
      return { report: inventory => fleetReport(store, config.deployment, inventory, config.delivery), close: store.close };
    }
    const installed = await verifyManifest(store, config, fingerprint, version);
    if (store.initializeSchema && installed !== version) {
      requireThat((await store.one("SELECT expires FROM split_runtime WHERE id=1")).expires === 0, "Stop the worker before migration.", 409);
      if (!installed) {
        await migrateCore(store, signInConfig(store, config));
        await connections(store, config.encryptionSecret);
      }
      await store.exec([splitBillingSchema, dispatchSchema, onboardingSchema].join("\n"));
      if (isolated) {
        await store.exec(checkoutSchema);
        await store.exec(chatSchema);
        if (hosted) {
          await store.exec(setupTicketSchema);
          await store.exec("ALTER TABLE split_runtime ADD COLUMN IF NOT EXISTS available_sizes TEXT[]");
        }
        if (config.workflows) {
          await automations(store, null, { automationEvents: true }, { authSecret: config.dispatchSecret });
          await store.exec(`ALTER TABLE dispatch_jobs DROP CONSTRAINT IF EXISTS dispatch_jobs_action_check;
            ALTER TABLE dispatch_jobs ADD CONSTRAINT dispatch_jobs_action_check
              CHECK(action IN ('create','reply','workflow','automation','review'));
            CREATE TABLE IF NOT EXISTS workflow_results(
              job TEXT PRIMARY KEY REFERENCES dispatch_jobs ON DELETE CASCADE,
              expires INTEGER NOT NULL, payload TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS workflow_expiry ON workflow_results(expires);
            ALTER TABLE schedules ADD COLUMN IF NOT EXISTS split_guard BOOLEAN CHECK (split_guard IS NULL);`);
        }
        if (config.delivery) {
          await store.exec(`${teamSchema}\n${previewGrantSchema}
            ALTER TABLE split_manifest ADD COLUMN IF NOT EXISTS preview_domain TEXT;
            ALTER TABLE split_runtime ADD COLUMN IF NOT EXISTS publishing BOOLEAN;
            ALTER TABLE dispatch_jobs DROP CONSTRAINT IF EXISTS dispatch_jobs_action_check;
            ALTER TABLE dispatch_jobs ADD CONSTRAINT dispatch_jobs_action_check
              CHECK(action IN ('create','reply','workflow','automation','review','delivery'));`);
          await store.run("UPDATE split_manifest SET preview_domain=? WHERE id=1", config.previewDomain);
        }
        await installRoles(store, config.deployment, hosted, config.workflows, config.delivery);
        await store.run("UPDATE split_manifest SET billing=? WHERE id=1", config.billingUrl ?? null);
      }
      await store.run("UPDATE split_manifest SET version=? WHERE id=1", version);
    }
    if (config.delivery) requireThat((await store.one("SELECT preview_domain FROM split_manifest WHERE id=1")).preview_domain === config.previewDomain,
      "Preview domain mismatch.", 503);
    const checkout = isolated && !config.signInEmails && config.billingUrl && ["billing","api"].includes(config.role)
      ? splitCheckout(store, config) : null;
    if (config.role === "billing") return { billing, checkout, close: store.close };
    if (config.role === "setup") return { store, verify, close: store.close };
    const dispatchSecret = boat
      ? createHmac("sha256", config.dispatchSecret).update(`carbon/boat/v1:${fingerprint}`).digest()
      : config.dispatchSecret;
    const queue = dispatchQueue(store, dispatchSecret, now, async row => {
      if (!["create","reply"].includes(row.action)) return;
      const write = await store.one(`SELECT machine FROM api_writes WHERE workspace=? AND member=? AND request=?
        AND issuer=? AND accepted=1`, row.workspace, row.member, row.request, row.issuer);
      return write?.machine;
    }, isolated && config.role === "api");
    async function verified(member) {
      const user = await store.one(`SELECT "emailVerified" AS verified FROM "user" WHERE id=?`, member);
      requireThat(user?.verified === true || user?.verified === 1, "Verify your email first.", 403);
    }
    async function verify(w, member) {
      await verified(member);
      return billing.verifiedAccess(w);
    }
    async function stats() {
      const { heartbeat, expires } = await store.one("SELECT heartbeat,expires FROM split_runtime WHERE id=1");
      const { count } = await store.one("SELECT COUNT(*) AS count FROM machines WHERE state NOT IN ('stopped','deleted')");
      return { version, workerOnline: expires > now(), heartbeat, activeMachines: Number(count), queue: await queue.stats() };
    }
    async function erase(workspace, confirm) {
      requireThat(!boat && config.role === "erase" && workspace && confirm, "Use the offline erase command.", 403);
      await store.atomic(async () => {
        const runtime = await store.one("SELECT expires FROM split_runtime WHERE id=1" + store.lock);
        requireThat(runtime?.expires === 0, "Shut the worker down cleanly first.", 409);
        const w = await store.one("SELECT name FROM workspaces WHERE id=?" + store.lock, workspace);
        requireThat(w?.name === confirm, "Confirm the exact workspace name.", 409);
        requireThat(!await store.one("SELECT 1 FROM machines WHERE workspace=? AND state NOT IN ('stopped','deleted')", workspace),
          "Wait for the fleet to stop.", 409);
        await deleteWorkspaceData(store, setupBuilds(store, {}, null, false), workspace);
      });
    }
    const chats = isolated ? splitChats(store, dispatchSecret) : null;
    const workflowSecret = config.workflows && createHmac("sha256", dispatchSecret).update("carbon/workflows/v1").digest();
    const app = { store, queue, billing, checkout, chats, verify, verified, stats, erase, workflowSecret, close: store.close };
    if (config.delivery) app.team = teamAccess(app);
    return app;
  } catch (error) {
    await store.close();
    throw error;
  }
}

export async function acquireWorker(store, hosted = false, { supervised, delivery, limits } = {}) {
  const id = randomUUID();
  const at = now();
  const result = await store.run(`UPDATE split_runtime SET owner=?,heartbeat=?,expires=?${hosted ? ",available_sizes=NULL" : ""}
    WHERE id=1 AND expires<=?`,
    id, at, at + 45, at);
  requireThat(result.changes, "Another worker owns this fleet.", 409);
  async function renew() {
    const at = now();
    const result = await store.run("UPDATE split_runtime SET heartbeat=?,expires=? WHERE id=1 AND owner=? AND expires>?",
      at, at + 45, id, at);
    requireThat(result.changes, "Worker lease lost.", 503);
  }
  const held = () => store.one("SELECT 1 FROM split_runtime WHERE id=1 AND owner=? AND expires>?", id, now());
  async function guard() {
    requireThat(await held(), "Worker lease lost.", 503);
  }
  async function fleetRoom() {
    const fleet = limits();
    const at = now();
    const totals = await store.one(`SELECT
      (SELECT COUNT(*) FROM machines WHERE state NOT IN ('stopped','deleted')) AS running,
      COUNT(CASE WHEN started>? THEN 1 END) AS minute, COUNT(CASE WHEN started>? THEN 1 END) AS hour,
      COUNT(*) AS day FROM usage WHERE started>?`, at - 60, at - 3600, at - 86400);
    return Math.min((supervised ? 1 : fleet.activeSandboxes) - Number(totals.running),
      fleet.creationRatePerMinute - Number(totals.minute), fleet.creationRequestsPerHour - Number(totals.hour),
      fleet.creationRequestsPerDay - Number(totals.day));
  }
  async function available(workspace, pending = 0, scan = {}) {
    if (!delivery) {
      const rows = await store.all(`SELECT workspace FROM machines WHERE state NOT IN ('stopped','deleted')`);
      return rows.length < 8 && rows.filter(row => row.workspace === workspace).length < 2;
    }
    const w = await store.one("SELECT id,plan,expires FROM workspaces WHERE id=?", workspace);
    if (!w || !store.active(w)) return true;
    scan.room ??= await fleetRoom();
    return pending < scan.room && store.startCapacity(w);
  }
  async function capacity(workspace) {
    await renew();
    requireThat(await available(workspace), "Fleet capacity reached.", 429);
  }
  const release = () => store.run(`UPDATE split_runtime SET owner=NULL,expires=0${
    hosted ? ",available_sizes=NULL,heartbeat=floor(extract(epoch FROM clock_timestamp()))::int" : ""}
    WHERE id=1 AND owner=?`, id);
  return { id, renew, guard, held, capacity, available, release };
}
