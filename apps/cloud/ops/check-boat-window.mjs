import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { inventory } from "../boatInventory.mjs";
import { boatWindow, checkIncluded } from "../boatWindow.mjs";
import { now, Refusal, requireThat } from "../plans.mjs";

function read(...args) {
  const { HOME, PATH } = process.env;
  return JSON.parse(execFileSync("boat", [...args, "--json", "--no-update"], {
    env: { HOME, PATH }, timeout: 10000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"],
  }));
}

try {
  const { CARBON_SPLIT_NAME, BOAT_API_KEY, CARBON_SPLIT_DATABASE_URL } = process.env;
  requireThat(process.argv.length === 2 && !BOAT_API_KEY && !CARBON_SPLIT_DATABASE_URL,
    "Use the operator login without runtime or database credentials.");
  const window = boatWindow(readFileSync(0, "utf8"), CARBON_SPLIT_NAME);
  const { limits, walletStatus } = read("billing", "--all");
  requireThat(limits?.teamId === window.teamId, "Boat organization mismatch.");
  requireThat(walletStatus?.autoTopUp?.enabled === false && walletStatus.balanceDollars === 0,
    "Verify automatic top-up is off and the wallet is empty.");
  const { items } = inventory(CARBON_SPLIT_NAME, read("list", "--all"), now());
  requireThat(!items.length && limits.activeSandboxes === 0, "Reconcile the whole Boat fleet before testing.");
  checkIncluded(limits, window);
  console.log("Boat preflight passed. Empty fleet, no wallet funding or extra starts. No machine created.");
} catch (error) {
  console.error("Keep compute off.", error instanceof Refusal ? error.message : "Check the window and operator access.");
  process.exitCode = 1;
}
