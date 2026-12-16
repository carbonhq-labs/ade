import { createHmac } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { requireThat } from "./plans.mjs";
import { hash } from "./store.mjs";
import { deployment, preflight } from "./splitDeployment.mjs";
import { deleteWorkspaceData } from "./service.mjs";
import { setupBuilds } from "./setupBuilds.mjs";
import { checkCleanup } from "./accountRemovalEvidence.mjs";

const tables = `account api_keys api_pins api_writes artifact_requests artifact_versions artifacts cloud_mode
  crew_items crew_requests dispatch_audit dispatch_jobs dispatch_lock github_receipts grants hosted_handoffs
  hosted_holds hosted_preview_grants hosted_work invite_targets invites issue_details issue_sources login_codes
  machine_job_boots machine_jobs machine_leases machine_setup machines member_details members pending_handoffs
  pending_prompts port_previews previous_sessions project_builds project_config project_copies project_details
  project_recipes projects provider_connections recipe_sync review_findings review_rounds review_settings reviews
  schedule_approvals schedule_events schedule_policies schedule_projects schedule_runs schedules session
  sharing_defaults snapshot_cleanup snapshot_cleanup_retry split_billing_receipts split_billing_retries split_chats
  split_checkout_tickets split_deleted_customers split_entitlements split_manifest split_onboarding_codes split_runtime
  split_setup_tickets task_cursors task_delivery task_events task_follows task_labels task_notices transcripts usage
  user verification workflow workflow_results workspace_log workspaces`.split(/\s+/);

async function offline(store, pins, identitySecret) {
  await store.run("SET LOCAL row_security=off");
  await store.run("SET LOCAL statement_timeout='10s'");
  await store.run(`LOCK TABLE ${tables.map(name => `public."${name}"`).join(",")} IN ACCESS EXCLUSIVE MODE NOWAIT`);
  requireThat(!await store.one(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
    AND (backend_type IS NULL OR backend_type='client backend')`), "Stop all other database clients.");
  requireThat(!await store.one(`SELECT 1 FROM pg_tables WHERE schemaname='public' AND NOT (tablename=ANY(?::text[]))
    UNION ALL SELECT 1 FROM pg_rules WHERE schemaname='public'
    UNION ALL SELECT 1 FROM pg_trigger WHERE (NOT tgisinternal OR tgenabled<>'O') AND tgrelid IN
      (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace)
    UNION ALL SELECT 1 FROM pg_constraint WHERE contype='f' AND (NOT convalidated OR connamespace<>'public'::regnamespace
      OR conrelid IN ('github_receipts'::regclass,'split_billing_receipts'::regclass,'split_deleted_customers'::regclass))
      AND confrelid IN (SELECT oid FROM pg_class WHERE relnamespace='public'::regnamespace)
    UNION ALL SELECT 1 WHERE current_setting('session_replication_role')<>'origin'`, tables),
  "Unexpected schema. Review before deleting.");
  const manifest = await store.one(`SELECT binding,version,preview_domain,identity FROM split_manifest WHERE id=1`);
  requireThat(manifest?.version === 7 && hash(JSON.stringify([manifest.binding, manifest.preview_domain, 7])) === pins &&
    manifest.identity === hash(identitySecret) && (await store.one("SELECT mode FROM cloud_mode WHERE id=1"))?.mode === "split-boat",
  "Check hosted deployment and identity pins.");
  const runtime = await store.one(`SELECT current_database() AS database,heartbeat FROM split_runtime
    WHERE id=1 AND owner IS NULL AND expires=0`);
  requireThat(runtime, "Shut the worker down cleanly.");
  return runtime;
}

async function checkScope(store, id, email) {
  const scope = `WITH owned AS (SELECT id FROM workspaces WHERE owner=?),
    project_ids AS (SELECT id FROM projects WHERE workspace IN (SELECT id FROM owned)),
    machine_ids AS (SELECT id FROM machines WHERE workspace IN (SELECT id FROM owned))`;
  async function reject(reason, ...conditions) {
    const sql = conditions.map(condition => `EXISTS (SELECT 1 FROM ${condition})`).join(" OR ");
    requireThat(!await store.one(`${scope} SELECT 1 FROM (SELECT ?::text AS uid,?::text AS address) target WHERE ${sql}`,
      id, id, email), reason);
  }
  const workspace = "workspace IN (SELECT id FROM owned)";
  const project = "project IN (SELECT id FROM project_ids)";
  const machine = "machine IN (SELECT id FROM machine_ids)";
  await reject("Account has shared data or other memberships.",
    `owned o WHERE NOT EXISTS (SELECT 1 FROM members WHERE workspace=o.id AND "user"=uid)
      OR NOT EXISTS (SELECT 1 FROM member_details WHERE workspace=o.id AND member=uid AND role='owner')`,
    `members WHERE ("user"=uid) IS DISTINCT FROM (${workspace})`,
    `member_details WHERE (member=uid) IS DISTINCT FROM (${workspace})`,
    `sharing_defaults WHERE member<>'' AND (member=uid) IS DISTINCT FROM (${workspace})`,
    `invites WHERE ${workspace}`, "invite_targets WHERE lower(email)=address",
    `grants WHERE "user"=uid OR resource IN (SELECT id FROM project_ids UNION ALL SELECT id FROM machine_ids)`,
    `hosted_handoffs WHERE recipient=uid OR ${machine}`,
    `transcripts WHERE creator=uid OR ${workspace}`,
    `artifacts WHERE creator=uid OR ${workspace} OR ${project} OR ${machine}`,
    `artifact_requests WHERE creator=uid OR ${workspace}`,
    `workspace_log WHERE actor<>'polar' AND (actor=uid) IS DISTINCT FROM (${workspace})`,
    `task_events WHERE actor IS NOT NULL AND (actor=uid) IS DISTINCT FROM (${machine})`,
    `task_follows WHERE (member=uid) IS DISTINCT FROM (${machine})`,
    `task_labels WHERE (resource IN (SELECT id FROM machine_ids)) IS DISTINCT FROM (${workspace})`,
    `task_notices n JOIN task_events e ON e.id=n.event WHERE n.machine<>e.machine`,
    `projects WHERE (creator=uid) IS DISTINCT FROM (${workspace}) OR (${workspace} AND audience<>'private')`,
    `machines WHERE (creator=uid) IS DISTINCT FROM (${workspace}) OR
      (${workspace} AND (audience<>'private' OR handoff_revision<>0))`,
    `machines m JOIN projects p ON p.id=m.project WHERE m.workspace IS DISTINCT FROM p.workspace`,
    `project_config WHERE (member=uid OR member IN (SELECT ':task:' || id FROM machine_ids))
      IS DISTINCT FROM (${project})`,
    `api_keys WHERE project IS NOT NULL AND (${project}) IS DISTINCT FROM (${workspace})`,
    `split_setup_tickets t JOIN session s ON s.id=t.session WHERE t.member<>s."userId"`);
  await reject("Resolve external links, publications and unsupported work first.",
    "verification", "login_codes", "snapshot_cleanup", "project_builds", "crew_items", "machine_jobs",
    `issue_sources WHERE ${workspace}`, `issue_details WHERE ${workspace}`,
    `task_delivery WHERE ${machine}`, `port_previews WHERE ${machine}`,
    `hosted_holds h JOIN dispatch_jobs j ON h.job=j.id WHERE ${machine} OR ${workspace}`,
    `hosted_work h JOIN dispatch_jobs j ON h.job=j.id WHERE (${machine}) IS DISTINCT FROM (${workspace})
      OR (${machine} AND (grant_id IS NOT NULL OR h.action NOT IN ('taskStop','taskResume')))`,
    `schedules WHERE creator=uid OR runner=uid OR ${workspace} OR atom IN (SELECT id FROM machine_ids)`,
    `schedule_projects WHERE ${project}`, `schedule_runs WHERE ${machine}`,
    `review_settings WHERE ${project}`, `review_findings WHERE ${project}`,
    `reviews WHERE ${project} OR ${machine}`, `review_rounds WHERE ${project} OR ${machine}`,
    `account WHERE ("userId"=uid AND ("providerId"<>'credential' OR "accountId"<>uid))
      OR ("accountId"=uid AND "userId"<>uid)`);
  await reject("Resolve billing and checkout first.",
    `workspaces WHERE owner=uid AND (subscription IS NOT NULL OR plan IS NOT NULL OR period IS NOT NULL
      OR expires IS NOT NULL OR checkout IS NOT NULL)`,
    `split_entitlements WHERE ${workspace}`, `split_billing_retries WHERE ${workspace}`,
    `split_checkout_tickets WHERE ${workspace} AND digest IS NOT NULL AND expires>extract(epoch FROM now())`);
  await reject("Drain jobs, prompts, leases and reservations first.",
    `dispatch_jobs WHERE state NOT IN ('succeeded','expired','failed') OR finished IS NULL OR payload IS NOT NULL
      OR lease IS NOT NULL OR "leaseUntil" IS NOT NULL OR (member=uid) IS DISTINCT FROM (${workspace})
      OR (task IS NOT NULL AND (task IN (SELECT id FROM machine_ids)) IS DISTINCT FROM (${workspace}))`,
    `api_writes WHERE accepted<>1 OR (member=uid) IS DISTINCT FROM (${workspace})
      OR (${machine}) IS DISTINCT FROM (${workspace})`,
    "pending_prompts", "pending_handoffs",
    "machines WHERE state NOT IN ('stopped','deleted') OR deadline IS NOT NULL",
    `machine_leases l JOIN machines m ON m.id=l.machine WHERE m.state<>'stopped' OR l.reason IS NULL OR l.extending IS NOT NULL
      OR l.awake IS NOT NULL OR l.active_since IS NOT NULL OR l.working<>0 OR l.waiting<>0 OR l.job<>0`,
    `usage u LEFT JOIN machines m ON m.id=u.machine WHERE m.id IS NULL OR m.workspace IS DISTINCT FROM u.workspace
      OR u.weight IS DISTINCT FROM m.weight OR u.period IS NULL OR u."end" IS NULL OR u.started IS NULL
      OR u."end"<u.started OR u."end">extract(epoch FROM now())`);
}

export async function accountRemoval(config, { action, request, evidence, cleanupKey, confirm }) {
  requireThat(config.role === "status" && !config.signInEmails && config.identitySecret?.length >= 32 &&
    ["check", "remove"].includes(action), "Use the offline hosted account command.");
  const { account, email, workspaces } = request;
  requireThat(typeof account === "string" && account.length > 0 && typeof email === "string" &&
    email === email.toLowerCase() && Array.isArray(workspaces) && isDeepStrictEqual(request, { account, email, workspaces }),
  "Check the exact account request.");
  const pins = preflight(config);
  const app = await deployment(config);
  const { store } = app;
  try {
    return await store.atomic(async () => {
      const { database, heartbeat } = await offline(store, pins, config.identitySecret);
      const user = await store.one(`SELECT id FROM "user" WHERE id=? AND email=? AND "emailVerified"=true`, account, email);
      const owned = await store.all("SELECT id,name,customer FROM workspaces WHERE owner=? ORDER BY id", account);
      requireThat(user && isDeepStrictEqual(workspaces, owned.map(({ id, name }) => ({ id, name }))) &&
        (action === "check" ? confirm === undefined : confirm === `REMOVE ${config.deployment} ${account}`),
      "Confirm the exact account, email and all owned workspaces.");
      await checkScope(store, account, email);
      for (const { id, customer } of owned) {
        if (customer !== null) requireThat(await store.one("SELECT 1 FROM split_deleted_customers WHERE digest=?",
          hash(JSON.stringify([id, customer]))), "Require the signed customer deletion event.");
      }
      const fleet = await store.all("SELECT id,state,provider,creator=? AS owned FROM machines ORDER BY id", account);
      const disks = fleet.filter(m => m.owned).map(({ id, provider }) => ({ id, provider }));
      const credentials = await store.all(`SELECT provider,encode(nonce,'hex') AS version FROM provider_connections
        WHERE owner=? ORDER BY provider`, account);
      const { at } = await store.one("SELECT floor(extract(epoch FROM clock_timestamp()))::int AS at");
      checkCleanup(cleanupKey, config.proofKeys.publicKey, evidence, {
        deployment: config.deployment, pins, database, account, workspaces: owned.map(({ id, customer }) => ({ id, customer })),
        disks, credentials,
      }, fleet, at, heartbeat);
      const summary = { action, workspaces: owned.length, machines: disks.length, credentials: credentials.length };
      if (action === "check") return summary;
      const recipient = createHmac("sha256", config.identitySecret)
        .update(JSON.stringify(["split-onboarding", email])).digest("hex");
      const builds = setupBuilds(store, {}, null, false);
      for (const { id } of owned) await deleteWorkspaceData(store, builds, id);
      await store.run("DELETE FROM split_onboarding_codes WHERE recipient=?", recipient);
      const deleted = await store.run(`DELETE FROM "user" WHERE id=? AND email=?`, account, email);
      requireThat(deleted.changes === 1 && !await store.one(`SELECT 1 FROM "user" WHERE id=?
        UNION ALL SELECT 1 FROM session WHERE "userId"=? UNION ALL SELECT 1 FROM account WHERE "userId"=?
        UNION ALL SELECT 1 FROM provider_connections WHERE owner=? UNION ALL SELECT 1 FROM workspaces WHERE owner=?
        UNION ALL SELECT 1 FROM split_onboarding_codes WHERE recipient=?`,
      account, account, account, account, account, recipient), "Could not verify deletion.");
      return summary;
    });
  } finally { await app.close(); }
}
