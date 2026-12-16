import { execFileSync } from "node:child_process";
import { inventory } from "../boatInventory.mjs";
import { now } from "../plans.mjs";

try {
  const { HOME, PATH, CARBON_SPLIT_NAME } = process.env;
  if (!HOME?.startsWith("/") || !PATH || process.argv.length !== 2 ||
      process.env.CARBON_SPLIT_PROFILE !== "boat" || process.env.CARBON_BOAT_DELIVERY !== "1" ||
      !/^[a-z0-9][a-z0-9-]{2,44}$/.test(CARBON_SPLIT_NAME ?? "") || CARBON_SPLIT_NAME === "replace-me" ||
      process.env.BOAT_API_KEY || process.env.CARBON_SPLIT_DATABASE_URL || process.env.CARBON_MONITOR_ALERT_TOKEN) {
    throw new Error();
  }
  const capturedAt = now();
  const page = execFileSync("boat", ["list", "--all", "--json", "--no-update"], {
    env: { HOME, PATH }, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8",
    timeout: 5000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024,
  });
  console.log(JSON.stringify(inventory(CARBON_SPLIT_NAME, JSON.parse(page), capturedAt)));
} catch {
  console.error("Boat inventory collection failed.");
  process.exitCode = 1;
}
