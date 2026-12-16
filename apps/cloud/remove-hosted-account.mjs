import { readFile } from "node:fs/promises";
import { accountRemoval } from "./accountRemoval.mjs";
import { Refusal, requireThat } from "./plans.mjs";
import { maintenanceConfig } from "./hostedMaintenance.mjs";

async function run(env) {
  const action = process.argv[2];
  requireThat(process.argv.length === 3 && ["check", "remove"].includes(action) &&
    env.CARBON_SPLIT_PROFILE === "boat" && env.CARBON_BOAT_DELIVERY === "1", "Use check or remove for hosted v7.");
  const config = maintenanceConfig(env, "status", [
    "REMOVE_REQUEST", "REMOVE_EVIDENCE", "REMOVE_PUBLIC_KEY", "REMOVE_CONFIRM",
  ], "Use a clean offline owner environment.");
  const request = JSON.parse(await readFile(env.CARBON_REMOVE_REQUEST, "utf8"));
  const evidence = JSON.parse(await readFile(env.CARBON_REMOVE_EVIDENCE, "utf8"));
  return accountRemoval(config, { action, request, evidence,
    cleanupKey: env.CARBON_REMOVE_PUBLIC_KEY, confirm: env.CARBON_REMOVE_CONFIRM });
}

run(process.env).then(result => console.log(JSON.stringify(result))).catch(error => {
  console.error(error instanceof Refusal ? error.message : "Removal refused. Check the offline environment, schema and evidence.");
  process.exitCode = 1;
});
