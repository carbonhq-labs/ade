import { now, requireThat } from "./plans.mjs";

export function boatWindow(value, deployment) {
  const window = JSON.parse(value);
  requireThat(window && Object.keys(window).length === 4 && window.deployment === deployment &&
    typeof deployment === "string" && /^[a-z0-9][a-z0-9-]{2,44}$/.test(deployment) && deployment !== "replace-me" &&
    typeof window.teamId === "string" && /^[a-zA-Z0-9_-]{8,128}$/.test(window.teamId) &&
    Number.isSafeInteger(window.start) && Number.isSafeInteger(window.end) &&
    window.end > window.start && window.end - window.start <= 3600, "Invalid supervised Boat window.", 503);
  checkTime(window);
  return window;
}

export function checkTime(window) {
  const at = now();
  requireThat(window.start <= at && at < window.end, "Outside the supervised Boat window.", 503);
}

export function checkIncluded(limits, window, extending = false) {
  checkTime(window);
  requireThat(limits?.teamId === window.teamId, "Boat organization mismatch.", 503);
  requireThat(limits.keepGoing?.mode === "fail" && limits.keepGoing.enabled === false,
    "Require Boat extra starts to fail, not use the wallet or invoice.", 503);
  requireThat(limits.wallet?.balanceDollars === 0 && limits.packBalanceSeconds === 0 &&
    limits.nextStartDollars === 0, "Require an empty wallet, no packs and included starts.", 503);
  const reserve = window.end - now() + 300;
  requireThat(limits.hasSubscription === true && limits.subscriptionStatus === "active" &&
    Date.parse(limits.subscriptionCurrentPeriodEnd) >= (window.end + 300) * 1000 &&
    Number.isSafeInteger(limits.subscriptionRemainingSeconds) && limits.subscriptionRemainingSeconds >= reserve &&
    Number.isSafeInteger(limits.creditBalanceSeconds) && limits.creditBalanceSeconds >= reserve,
  "Insufficient included Boat time for this window.", 503);
  requireThat(limits.machineTypes?.some(m => m.type === "small" && m.available === true) &&
    (extending || (limits.canStart === true && limits.startWindowFull === null)),
  "Small Boat machines or included starts unavailable.", 503);
}

async function notifyStartLimit(limits, window, onLimit) {
  const full = limits?.startWindowFull;
  if (!onLimit || limits?.teamId !== window.teamId || limits.keepGoing?.mode !== "fail" ||
      limits.keepGoing.enabled !== false || full?.paidBy !== null || !["minute", "hour", "day"].includes(full.window) ||
      now() < window.start || now() >= window.end) return;
  try { await onLimit(); }
  catch { console.error("Boat plan alert submission failed."); }
}

export async function checkWorkerLimits(limits, window, extending, onLimit) {
  if (!extending) await notifyStartLimit(limits, window, onLimit);
  checkIncluded(limits, window, extending);
}

export function supervisedBoat(boat, guard, allocation, window, onLimit) {
  async function recheckStartLimit() {
    await guard();
    checkTime(window);
    await notifyStartLimit(JSON.parse(await boat("limits", "--all", "--json")), window, onLimit);
  }
  let spending = false;
  return async (op, ...args) => {
    const at = now();
    await guard();
    if (["info", "list", "stop", "delete"].includes(op)) return boat(op, ...args);
    checkTime(window);
    if (!["new", "resume", "extend"].includes(op)) return boat(op, ...args);
    requireThat(!spending, "Another Boat allocation is pending.", 429);
    spending = true;
    try {
      const ttl = args.indexOf("--ttl") + 1;
      const deadline = at + Number(args[ttl]);
      requireThat(ttl && Number.isSafeInteger(deadline) && deadline <= window.end &&
        (op !== "new" || (args[0] === "--type" && args[1] === "small")), "Unapproved Boat allocation.", 503);
      await allocation.verifyFleet(op, op === "new" ? undefined : args[0]);
      const limits = JSON.parse(await boat("limits", "--all", "--json"));
      await checkWorkerLimits(limits, window, op === "extend", onLimit);
      requireThat(limits.activeSandboxes === (op === "extend" ? 1 : 0), "Boat fleet count changed.", 503);
      await guard();
      checkTime(window);
      const seconds = deadline - now();
      requireThat(seconds > 0, "Boat reservation expired.", 503);
      args[ttl] = String(seconds);
      try {
        return await boat(op, ...args);
      } catch (error) {
        if (onLimit && op !== "extend") {
          recheckStartLimit().catch(() => console.error("Could not confirm Boat limits after a failed start."));
        }
        throw error;
      }
    } finally {
      spending = false;
    }
  };
}
