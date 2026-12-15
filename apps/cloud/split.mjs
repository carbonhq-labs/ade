import { once } from "node:events";
import { deployment } from "./splitDeployment.mjs";
import { hostedApi } from "./splitApi.mjs";
import { privateWorker } from "./splitWorker.mjs";
import { local } from "./local.mjs";
import { plans } from "./plans.mjs";

process.umask(0o077);
const env = process.env;
const role = process.argv[2];
const config = {
  role, deployment: env.CARBON_SPLIT_NAME, profile: env.CARBON_SPLIT_PROFILE,
  databaseUrl: env.CARBON_SPLIT_DATABASE_URL, file: env.CARBON_SPLIT_FILE,
  url: env.CARBON_SPLIT_URL, dispatchSecret: env.CARBON_DISPATCH_SECRET,
  proofSecret: env.CARBON_PROOF_SECRET, identitySecret: env.CARBON_IDENTITY_SECRET,
  workerSecret: env.CARBON_WORKER_SECRET, encryptionSecret: env.CARBON_ENCRYPTION_SECRET,
  polar: { products: plans.map(p => "test-" + p.id) },
};

async function run() {
  if (env.BOAT_API_KEY || env.POLAR_ACCESS_TOKEN || env.POLAR_WEBHOOK_SECRET || env.PREVIEW_CODE || env.DATABASE_URL ||
      config.profile !== "rehearsal") throw new Error("Use an isolated rehearsal environment.");
  let app;
  if (role === "api") {
    app = await hostedApi(config);
    app.server.listen(Number(new URL(config.url).port), "127.0.0.1");
    try { await once(app.server, "listening"); }
    catch (error) { await app.close(); throw error; }
  } else if (role === "worker") {
    const driver = await local();
    try { app = await privateWorker(config, driver); }
    catch (error) { await driver.close(); throw error; }
    app.failed.then(() => { process.exitCode = 1; });
  } else {
    if (!["status","migrate","erase"].includes(role)) throw new Error("Unknown role.");
    app = await deployment(config);
    try {
      if (role === "erase") await app.erase(env.CARBON_ERASE_WORKSPACE, env.CARBON_ERASE_CONFIRM);
      console.log(JSON.stringify(await app.stats()));
    }
    finally { await app.close(); }
    return;
  }
  let closing;
  const shutdown = () => closing ??= app.close().catch(() => { process.exitCode = 1; });
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  console.log(`Rehearsal ${role} ready`);
}

run().catch(() => {
  console.error("Cannot start split rehearsal. Check role, isolated database, migration, secrets and worker ownership.");
  process.exitCode = 1;
});
