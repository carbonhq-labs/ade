import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const codes = new Set([
  "workerOffline", "invalidHeartbeat", "lostClaims", "overdueJobs", "overdueDeliveries", "proofDeadlineMismatch",
  "billingRetries", "staleProofs", "uncertainPrompts", "duplicateProvider", "reservedAfterStop", "unownedMachines",
  "staleMachines", "missingAllocation", "stalledTransitions", "expiredMachines", "reservationMismatch",
  "overlappingUsage", "invalidUsage", "overBudget", "orphanProvider", "providerMismatch", "providerState",
  "missingProvider", "missingInventory",
]);
const failed = { event: "checkFailed", alerts: {} };
const count = value => Number.isSafeInteger(value) && value >= 0;

export function monitorEvent({ status, stdout, error }, recordQueue) {
  if (error || ![0, 2].includes(status)) return failed;
  let report;
  try { report = JSON.parse(stdout); } catch { return failed; }
  const { alerts, workerOnline, inventoryChecked, at, activeMachines, queue } = report ?? {};
  if (!Number.isSafeInteger(at) || at <= 0 || !count(activeMachines) ||
      ![queue?.queued, queue?.claimed, queue?.failed, queue?.expired].every(count) ||
      !alerts || typeof alerts !== "object" || Array.isArray(alerts) ||
      workerOnline !== !alerts.workerOffline || inventoryChecked !== !alerts.missingInventory) return failed;
  const entries = Object.entries(alerts);
  if ((status === 2) !== (entries.length > 0) ||
      entries.some(([code, value]) => !codes.has(code) || !count(value) || value === 0)) return failed;
  const { queued, claimed, failed: failures, expired } = queue;
  recordQueue?.({ at, queue: { queued, claimed, failed: failures, expired } });
  return { event: status === 2 ? "incident" : "resolve", alerts: Object.fromEntries(entries) };
}

function check(env, recordQueue) {
  if (env.CARBON_SPLIT_PROFILE !== "boat" || env.CARBON_BOAT_DELIVERY !== "1") return failed;
  if (Object.keys(env).some(key => env[key] && /^(BOAT_|HOG_|POSTHOG_|RESEND_|PGOPTIONS$|DATABASE_URL$)/.test(key))) return failed;
  const script = fileURLToPath(new URL("./split.mjs", import.meta.url));
  return monitorEvent(spawnSync(process.execPath, [script, "monitor"], {
    env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 15000, killSignal: "SIGKILL", maxBuffer: 65536,
  }), recordQueue);
}

export function alertSender(url, token, drill = false) {
  const endpoint = new URL(url);
  if (!/^https:\/\/[^/]/.test(url) || /[\s\\?#@]/.test(url) ||
      (endpoint.pathname === "/carbon-monitor-drill") !== drill ||
      !/^[a-zA-Z0-9_-]{32,256}$/.test(token ?? "") || process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0" || process.env.NODE_DEBUG) {
    throw new Error();
  }
  return async message => {
    const response = await fetch(endpoint, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(4000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(message),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error();
  };
}

async function run() {
  const logQueue = process.argv.length === 3 && process.argv[2] === "--log-queue";
  if (process.argv.length !== 2 && !logQueue) throw new Error();
  const { CARBON_MONITOR_ALERT_URL: url, CARBON_MONITOR_ALERT_TOKEN: token, ...env } = process.env;
  const send = alertSender(url, token);
  const message = check(env, logQueue ? report => console.log(JSON.stringify(report)) : undefined);
  await send(message);
  console.log(JSON.stringify(message));
  process.exitCode = message.event === "resolve" ? 0 : message.event === "incident" ? 2 : 1;
}

if (import.meta.main) run().catch(() => {
  console.error("Monitor alert not delivered. Check configuration and receiver availability.");
  process.exitCode = 1;
});
