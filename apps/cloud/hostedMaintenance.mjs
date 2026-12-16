import { isDeepStrictEqual } from "node:util";
import { plans, requireThat } from "./plans.mjs";

const cascades = {
  '("userId") REFERENCES "user"(id)': "account session",
  '(owner) REFERENCES "user"(id)': "provider_connections",
  '(recipient) REFERENCES "user"(id)': "hosted_handoffs",
  '(workspace, member) REFERENCES members(workspace, "user")': "api_keys split_checkout_tickets split_setup_tickets",
  "(workspace) REFERENCES workspaces(id)": `api_writes artifact_requests artifacts dispatch_jobs issue_details
    issue_sources member_details schedules split_billing_retries split_entitlements workflow workspace_log`,
  "(project) REFERENCES projects(id)": `api_keys artifacts project_builds project_copies project_details project_recipes
    recipe_sync review_findings review_rounds review_settings reviews schedule_projects`,
  "(machine) REFERENCES machines(id)": `api_pins artifacts hosted_handoffs hosted_holds hosted_work machine_jobs machine_leases
    machine_setup pending_handoffs pending_prompts port_previews previous_sessions split_chats task_cursors task_delivery
    task_events task_follows`,
  "(parent) REFERENCES machines(id)": "crew_items crew_requests",
  "(machine, id) REFERENCES machine_jobs(machine, id)": "machine_job_boots",
  "(machine, member) REFERENCES task_follows(machine, member)": "task_notices",
  "(event) REFERENCES task_events(id)": "task_notices",
  "(job) REFERENCES dispatch_jobs(id)": "dispatch_audit hosted_holds hosted_work workflow_results",
  "(artifact) REFERENCES artifacts(id)": "artifact_versions",
  "(handoff) REFERENCES hosted_handoffs(grant_id)": "hosted_preview_grants",
  "(preview) REFERENCES port_previews(id)": "hosted_preview_grants",
  "(token) REFERENCES invites(token)": "invite_targets",
  "(schedule) REFERENCES schedules(id)": "schedule_events schedule_policies schedule_projects schedule_runs",
  "(schedule) REFERENCES schedule_projects(schedule)": "schedule_approvals",
  "(id) REFERENCES schedule_runs(id)": "schedule_events",
  "(name) REFERENCES snapshot_cleanup(name)": "snapshot_cleanup_retry",
  "(session) REFERENCES session(id)": "split_setup_tickets",
};
const edges = Object.entries(cascades).flatMap(([key, names]) => names.split(/\s+/).map(table =>
  ({ table, definition: `FOREIGN KEY ${key} ON DELETE CASCADE` })));
const tables = [...new Set([...edges.map(edge => edge.table), ...`cloud_mode dispatch_lock github_receipts grants invites
  login_codes machines members project_config projects sharing_defaults snapshot_cleanup split_billing_receipts
  split_deleted_customers split_manifest split_onboarding_codes split_runtime task_labels transcripts usage user
  verification workspaces`.split(/\s+/)])];

export async function lockHostedTables(store) {
  await store.run("SET LOCAL row_security=off");
  await store.run("SET LOCAL search_path=pg_catalog,public");
  await store.run("SET LOCAL statement_timeout='10s'");
  await store.run(`LOCK TABLE ${tables.map(name => `public."${name}"`).join(",")} IN ACCESS EXCLUSIVE MODE NOWAIT`);
}

export async function verifyDeletionPaths(store) {
  requireThat(!await store.one(`SELECT 1 FROM pg_tables WHERE schemaname='public' AND NOT (tablename=ANY(?::text[]))
    UNION ALL SELECT 1 FROM pg_rules WHERE schemaname='public'
    UNION ALL SELECT 1 FROM pg_trigger WHERE (NOT tgisinternal OR tgenabled<>'O') AND tgrelid IN
      (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace)
    UNION ALL SELECT 1 FROM pg_constraint WHERE contype='f' AND (NOT convalidated OR connamespace<>'public'::regnamespace)
      AND confrelid IN (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace)
    UNION ALL SELECT 1 WHERE current_setting('session_replication_role')<>'origin'`, tables),
  "Unexpected schema. Revocation or removal would be unsafe.");
  const actual = await store.all(`SELECT t.relname AS "table",pg_get_constraintdef(c.oid) AS definition
    FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid
    WHERE c.contype='f' AND c.confdeltype NOT IN ('a','r') AND t.relnamespace='public'::regnamespace`);
  requireThat(actual.length === edges.length && isDeepStrictEqual(new Set(actual), new Set(edges)),
    "Unexpected deletion paths. Review before deleting.");
}

export function maintenanceConfig(env, role, extra, message) {
  const products = plans.map(p => `BOAT_${p.id.toUpperCase()}_PRODUCT`);
  const allowed = new Set([
    "SPLIT_PROFILE", "SPLIT_NAME", "SPLIT_DATABASE_URL", "SPLIT_URL", "BOAT_PROOF_PUBLIC_KEY",
    "BOAT_POLAR_ORGANIZATION", "BOAT_WORKFLOWS", "BOAT_DELIVERY", "BOAT_PREVIEW_DOMAIN",
    "DISPATCH_SECRET", "IDENTITY_SECRET", ...products, ...extra,
  ].map(name => "CARBON_" + name));
  for (const name of Object.keys(env)) {
    requireThat(!env[name] || allowed.has(name) ||
      !/^(CARBON_|BOAT_|POLAR_|GITHUB_|GH_|RESEND_|ANTHROPIC_|BETTER_AUTH_|HOG_|POSTHOG_|DATABASE_URL$|PGOPTIONS$|PREVIEW_CODE$|DESKTOP_ORIGIN$)/.test(name),
    message);
  }
  const db = new URL(env.CARBON_SPLIT_DATABASE_URL);
  requireThat(["postgres:", "postgresql:"].includes(db.protocol) && /^\/[a-zA-Z0-9_-]+$/.test(db.pathname) &&
    db.pathname !== "/postgres" && !db.hash && !(db.username && db.searchParams.has("user")) &&
    (db.hostname ? !db.searchParams.has("host") && db.searchParams.get("sslmode") === "verify-full" :
      db.searchParams.get("host")?.startsWith("/")) &&
    [...db.searchParams.keys()].every(k => ["host", "user", "sslmode", "sslrootcert"].includes(k) &&
      db.searchParams.getAll(k).length === 1), "Use a dedicated Postgres socket or direct TLS connection.");
  return {
    role, profile: env.CARBON_SPLIT_PROFILE, deployment: env.CARBON_SPLIT_NAME,
    databaseUrl: env.CARBON_SPLIT_DATABASE_URL, url: env.CARBON_SPLIT_URL,
    proofKeys: { publicKey: env.CARBON_BOAT_PROOF_PUBLIC_KEY }, organizationId: env.CARBON_BOAT_POLAR_ORGANIZATION,
    delivery: env.CARBON_BOAT_DELIVERY === "1", previewDomain: env.CARBON_BOAT_PREVIEW_DOMAIN,
    polar: { products: products.map(key => env[`CARBON_${key}`]) },
    dispatchSecret: env.CARBON_DISPATCH_SECRET, identitySecret: env.CARBON_IDENTITY_SECRET,
  };
}
