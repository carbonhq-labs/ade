import { plans, requireThat, sizes } from "./plans.mjs";

function compareInventory(inventory, deployment, at, machines, alert, delivery) {
  requireThat(inventory?.deployment === deployment && inventory.complete === true &&
    Number.isSafeInteger(inventory.capturedAt) && inventory.capturedAt <= at && at - inventory.capturedAt <= 120 &&
    Array.isArray(inventory.items), "Use a fresh, complete inventory for this deployment.");
  const byId = new Map(machines.map(m => [m.id, m]));
  const byProvider = new Map(machines.filter(m => m.provider).map(m => [m.provider, m]));
  const seen = new Set();
  for (const { id, machine, state } of inventory.items) {
    requireThat(typeof id === "string" && /^bx_\w+$/.test(id) && !seen.has(id) &&
      (machine === null || typeof machine === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(machine)) &&
      ["running","stopped","unknown"].includes(state), "Invalid inventory entry.");
    seen.add(id);
    const m = byProvider.get(id) ?? byId.get(machine);
    if (!m || m.state === "deleted") alert("orphanProvider");
    else if (m.provider !== id || ((delivery || machine) && m.id !== machine)) alert("providerMismatch");
    else if (state === "unknown" || (state === "running" && m.state === "stopped") ||
      (state === "stopped" && m.state === "running")) alert("providerState");
  }
  for (const m of machines) {
    if (m.provider?.startsWith("bx_") && m.state !== "deleted" && !seen.has(m.provider)) alert("missingProvider");
  }
}

export async function fleetReport(store, deployment, inventory, delivery = false) {
  return store.atomic(async () => {
    await store.run("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    await store.run("SET LOCAL statement_timeout = '10s'");
    const { at, heartbeat, expires } = await store.one(`SELECT floor(extract(epoch FROM now()))::int AS at,
      heartbeat,expires FROM split_runtime WHERE id=1`);
    const alerts = {};
    const alert = (code, count = 1) => { if (count) alerts[code] = (alerts[code] ?? 0) + count; };
    const workerOnline = expires > at;
    if (!workerOnline) alert("workerOffline");
    else if (!heartbeat || heartbeat > at + 10 || at - heartbeat >= 45) alert("invalidHeartbeat");

    const queue = await store.one(`SELECT
      count(*) FILTER (WHERE state='queued')::int AS queued,
      count(*) FILTER (WHERE state='claimed')::int AS claimed,
      count(*) FILTER (WHERE state='failed')::int AS failed,
      count(*) FILTER (WHERE state='expired')::int AS expired,
      ? - min(created) FILTER (WHERE state IN ('claimed','queued')) AS "oldestSeconds",
      count(*) FILTER (WHERE state='claimed' AND ("leaseUntil" IS NULL OR "leaseUntil"<=?))::int AS "lostClaims",
      count(*) FILTER (WHERE state IN ('claimed','queued') AND (created<=? OR deadline<=?))::int AS overdue
      FROM dispatch_jobs`, at, at, at - 300, at);
    alert("lostClaims", queue.lostClaims);
    alert("overdueJobs", queue.overdue);
    if (delivery) {
      const { overdue } = await store.one("SELECT count(*)::int AS overdue FROM task_delivery WHERE held=0 AND due<=?", at - 300);
      alert("overdueDeliveries", overdue);
      const { unverified } = await store.one(`SELECT count(*)::int AS unverified FROM machines m
        LEFT JOIN machine_leases l ON l.machine=m.id LEFT JOIN split_entitlements e ON e.workspace=m.workspace
        WHERE m.state NOT IN ('stopped','deleted') AND (e.verified IS NULL OR e.verified>? OR
          e.verified<=? OR coalesce(l.extending,m.deadline)>e.verified::bigint+86400)`, at, at - 86400);
      alert("proofDeadlineMismatch", unverified);
    }
    const billing = await store.one(`SELECT
      (SELECT count(*)::int FROM split_billing_retries WHERE due<=?) AS retries,
      (SELECT count(*)::int FROM split_entitlements WHERE verified<=?) AS proofs,
      (SELECT count(*)::int FROM pending_prompts WHERE state='uncertain' AND created<=?) AS uncertain`,
      at - 60, at - 12 * 3600 - 60, at - 300);
    alert("billingRetries", billing.retries);
    alert("staleProofs", billing.proofs);
    alert("uncertainPrompts", billing.uncertain);

    const machines = await store.all(`WITH reservations AS (
        SELECT machine,count(*)::int AS held,max("end") AS until,max(period) AS period,max(weight) AS weight
        FROM usage WHERE "end">? GROUP BY machine
      )
      SELECT m.id,m.state,m.provider,m.size,m.weight,m.created,coalesce(l.extending,m.deadline) AS deadline,
        l.heartbeat,l.period,w.period AS current_period,w.expires,r.held,r.until,r.period AS reserved_period,r.weight AS reserved_weight
      FROM machines m LEFT JOIN machine_leases l ON l.machine=m.id
      LEFT JOIN workspaces w ON w.id=m.workspace LEFT JOIN reservations r ON r.machine=m.id
      WHERE m.state NOT IN ('stopped','deleted') OR r.held IS NOT NULL OR
        (m.state='stopped' AND left(m.provider,3)='bx_')`, at);
    let activeMachines = 0;
    const providers = new Set();
    for (const m of machines) {
      if (m.provider?.startsWith("bx_")) {
        if (providers.has(m.provider)) alert("duplicateProvider");
        providers.add(m.provider);
      }
      if (["stopped","deleted"].includes(m.state)) {
        if (m.held) alert("reservedAfterStop");
        continue;
      }
      activeMachines++;
      if (!workerOnline) alert("unownedMachines");
      if (m.state === "running") {
        if (!m.heartbeat || at - m.heartbeat >= 60) alert("staleMachines");
        if (!m.provider) alert("missingAllocation");
      } else if (at - (m.heartbeat ?? m.created) >= 300) alert("stalledTransitions");
      if (!m.deadline || m.deadline <= at) alert("expiredMachines");
      if (m.held !== 1 || m.until !== m.deadline || m.reserved_period !== m.period || m.period !== m.current_period ||
          m.reserved_weight !== m.weight || sizes.find(s => s.id === m.size)?.weight !== m.weight ||
          !m.expires || m.deadline > m.expires) alert("reservationMismatch");
    }
    const usage = await store.one(`WITH spans AS (
        SELECT machine,workspace,period,started,"end",weight,
          max("end") OVER (PARTITION BY machine ORDER BY started,id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS prior
        FROM usage
      )
      SELECT count(*) FILTER (WHERE u.started<u."end" AND u.prior>u.started)::int AS overlapping,
        count(*) FILTER (WHERE m.id IS NULL OR u.workspace IS DISTINCT FROM m.workspace OR u.period IS NULL OR
          u.started IS NULL OR u.started>? OR u."end" IS NULL OR u."end"<u.started OR u.weight IS DISTINCT FROM m.weight)::int AS invalid
      FROM spans u LEFT JOIN machines m ON m.id=u.machine`, at);
    alert("overlappingUsage", usage.overlapping);
    alert("invalidUsage", usage.invalid);
    const budgets = await store.all(`SELECT w.plan,sum((u."end"::bigint-u.started)*u.weight) AS reserved
      FROM workspaces w JOIN usage u ON u.workspace=w.id AND u.period=w.period
      WHERE w.plan IS NOT NULL GROUP BY w.id,w.plan`);
    for (const { plan, reserved } of budgets) {
      const limit = plans.find(p => p.id === plan);
      if (!limit || Number(reserved) > limit.minutes * 60) alert("overBudget");
    }
    if (inventory !== undefined) compareInventory(inventory, deployment, at, machines, alert, delivery);
    else if (delivery || providers.size) alert("missingInventory");
    return { at, workerOnline, heartbeat, activeMachines, queue, inventoryChecked: inventory !== undefined, alerts };
  });
}
