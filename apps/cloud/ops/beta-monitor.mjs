import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { alertSender } from "../monitorAlerts.mjs";
import { now } from "../plans.mjs";

const failed = { event: "checkFailed", alerts: {} };

async function collect(path) {
  const started = now();
  const socket = connect({ path, signal: AbortSignal.timeout(6000) });
  const chunks = [];
  let size = 0;
  for await (const chunk of socket) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) throw new Error();
    chunks.push(chunk);
  }
  const snapshot = JSON.parse(Buffer.concat(chunks));
  if (snapshot?.deployment !== process.env.CARBON_SPLIT_NAME || snapshot.complete !== true ||
      !Array.isArray(snapshot.items) || !Number.isSafeInteger(snapshot.capturedAt) ||
      snapshot.capturedAt < started || snapshot.capturedAt > now()) throw new Error();
  return snapshot;
}

async function tick(path) {
  const { CARBON_MONITOR_ALERT_URL, CARBON_MONITOR_ALERT_TOKEN } = process.env;
  const send = alertSender(CARBON_MONITOR_ALERT_URL, CARBON_MONITOR_ALERT_TOKEN);
  let snapshot;
  try {
    if (!isAbsolute(path) || process.env.CARBON_SPLIT_PROFILE !== "boat" ||
        process.env.CARBON_BOAT_DELIVERY !== "1" || !process.env.CARBON_SPLIT_NAME) throw new Error();
    snapshot = await collect(path);
  } catch {
    console.error("No fresh Boat inventory for this check.");
    await send(failed);
    return 1;
  }
  const dir = await mkdtemp(join(tmpdir(), "carbon-monitor-"));
  try {
    const file = join(dir, "inventory");
    await writeFile(file, JSON.stringify(snapshot), { mode: 0o600, flag: "wx" });
    const script = fileURLToPath(new URL("../monitorAlerts.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [script, "--log-queue"], {
      env: { ...process.env, CARBON_SPLIT_INVENTORY: file }, stdio: ["ignore", "inherit", "inherit"],
      timeout: 21000, killSignal: "SIGKILL",
    });
    return result.status ?? 1;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

try {
  if (process.argv.length !== 3) throw new Error();
  if (process.argv[2] === "--failure") {
    await alertSender(process.env.CARBON_FAILURE_ALERT_URL, process.env.CARBON_FAILURE_ALERT_TOKEN)(failed);
  } else {
    process.exitCode = await tick(process.argv[2]);
  }
} catch {
  console.error("Monitor tick or alert delivery failed.");
  process.exitCode = 1;
}
