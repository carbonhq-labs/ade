import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { deployment } from "./splitDeployment.mjs";
import { grantMonitor } from "./splitRoles.mjs";
import { hostedApi } from "./splitApi.mjs";
import { privateBoatWorker, privateWorker } from "./splitWorker.mjs";
import { local } from "./local.mjs";
import { plans } from "./plans.mjs";
import { livePolar, sandbox } from "./billing.mjs";
import { billingService, verificationMail } from "./splitProviders.mjs";
import { setupService } from "./splitSetup.mjs";
import { githubPublisher } from "./publicationGithub.mjs";

process.umask(0o077);
const env = process.env;
const role = process.argv[2];
const boat = env.CARBON_SPLIT_PROFILE === "boat";
const hosted = boat && ["boat-api","boat-billing","boat-setup"].includes(role);
const config = {
  role: hosted ? role.slice(5) : role === "grant-monitor" ? "status" : ["boat-check","boat-worker"].includes(role) ? "worker" : role,
  deployment: env.CARBON_SPLIT_NAME, profile: env.CARBON_SPLIT_PROFILE,
  databaseUrl: env.CARBON_SPLIT_DATABASE_URL, file: env.CARBON_SPLIT_FILE,
  url: env.CARBON_SPLIT_URL, dispatchSecret: env.CARBON_DISPATCH_SECRET,
  proofSecret: env.CARBON_PROOF_SECRET, identitySecret: env.CARBON_IDENTITY_SECRET,
  workerSecret: env.CARBON_WORKER_SECRET, encryptionSecret: env.CARBON_ENCRYPTION_SECRET,
  polar: { products: plans.map(p => "test-" + p.id) },
};

async function run() {
  if (env.BOAT_API_KEY || env.POLAR_ACCESS_TOKEN || env.POLAR_WEBHOOK_SECRET || env.PREVIEW_CODE || env.DATABASE_URL ||
      !["rehearsal","isolated","boat"].includes(config.profile)) throw new Error("Use a dedicated deployment.");
  if ((!hosted || role !== "boat-billing") && (env.CARBON_BOAT_POLAR_TOKEN || env.CARBON_BOAT_POLAR_WEBHOOK ||
      env.CARBON_BOAT_PROOF_PRIVATE_KEY)) throw new Error("Keep live credentials on the private billing service.");
  if (env.CARBON_BOAT_SENDMAIL && (!hosted || role !== "boat-api")) throw new Error("Keep mail on the hosted API.");
  if (env.GITHUB_APP_PRIVATE_KEY || env.GITHUB_APP_ID || env.GITHUB_APP_SLUG) throw new Error("Use a separate publishing App.");
  const publisher = { GITHUB_APP_ID: env.CARBON_BOAT_APP_ID, GITHUB_APP_SLUG: env.CARBON_BOAT_APP_SLUG,
    GITHUB_APP_PRIVATE_KEY: env.CARBON_BOAT_APP_PRIVATE_KEY };
  if (Object.values(publisher).some(Boolean) || env.CARBON_BOAT_PUBLISH_APPROVE) {
    if (!boat || role !== "boat-worker" || env.CARBON_BOAT_DELIVERY !== "1" ||
        env.CARBON_BOAT_PUBLISH_APPROVE !== config.deployment || !Object.values(publisher).every(Boolean)) {
      throw new Error("Use a dedicated, approved publishing worker.");
    }
    config.publisher = githubPublisher(publisher);
    config.approvePublishing = env.CARBON_BOAT_PUBLISH_APPROVE;
  }
  if (boat) {
    if ((!hosted && !["boat-check","boat-worker","migrate","status","monitor","grant-monitor"].includes(role)) ||
        env.CARBON_PROOF_PUBLIC_KEY || env.CARBON_SPLIT_BILLING_PORT || env.CARBON_SPLIT_SENDMAIL ||
        plans.some(p => env[`CARBON_SPLIT_${p.id.toUpperCase()}_PRODUCT`])) throw new Error("Keep rehearsal settings separate.");
    config.proofKeys = { publicKey: env.CARBON_BOAT_PROOF_PUBLIC_KEY };
    config.polar.products = plans.map(p => env[`CARBON_BOAT_${p.id.toUpperCase()}_PRODUCT`]);
    config.organizationId = env.CARBON_BOAT_POLAR_ORGANIZATION;
    config.workflows = env.CARBON_BOAT_WORKFLOWS === "1";
    config.delivery = env.CARBON_BOAT_DELIVERY === "1";
    config.previewDomain = env.CARBON_BOAT_PREVIEW_DOMAIN;
    if (hosted) {
      config.approveHosted = env.CARBON_BOAT_HOSTED_APPROVE;
      if (role !== "boat-setup") config.billingUrl = config.url;
      if (role === "boat-api") config.mail = verificationMail(env.CARBON_BOAT_SENDMAIL ?? "");
      if (role === "boat-billing") {
        config.polar = livePolar(env);
        config.proofKeys.privateKey = env.CARBON_BOAT_PROOF_PRIVATE_KEY;
      }
    }
  }
  if (config.profile === "isolated") {
    if (["api","billing","migrate"].includes(role) || env.CARBON_SPLIT_BILLING_PORT) {
      const port = Number(env.CARBON_SPLIT_BILLING_PORT);
      if (!Number.isInteger(port) || port < 1 || port > 65535 || port === Number(new URL(config.url).port)) {
        throw new Error("Choose a separate billing port.");
      }
      config.billingUrl = "http://127.0.0.1:" + port;
    }
    config.proofKeys = { publicKey: env.CARBON_PROOF_PUBLIC_KEY, privateKey: env.CARBON_PROOF_PRIVATE_KEY };
    const products = plans.map(p => env[`CARBON_SPLIT_${p.id.toUpperCase()}_PRODUCT`]);
    if (products.some(Boolean)) config.polar.products = products;
    if (role === "billing") {
      config.polar = sandbox({
        POLAR_ACCESS_TOKEN: env.CARBON_SPLIT_SANDBOX_TOKEN, POLAR_WEBHOOK_SECRET: env.CARBON_SPLIT_SANDBOX_WEBHOOK,
        POLAR_PLUS_PRODUCT: products[0], POLAR_PRO_PRODUCT: products[1], POLAR_MAX_PRODUCT: products[2],
      });
    }
  }
  if (role !== "billing" && (env.CARBON_SPLIT_SANDBOX_TOKEN || env.CARBON_SPLIT_SANDBOX_WEBHOOK || env.CARBON_PROOF_PRIVATE_KEY)) {
    throw new Error("Billing credentials on the wrong role.");
  }
  let app;
  if (hosted || role === "api" || role === "billing") {
    if (role === "api") {
      config.desktopOrigin = env.DESKTOP_ORIGIN;
      if (env.CARBON_SPLIT_SENDMAIL) config.mail = verificationMail(env.CARBON_SPLIT_SENDMAIL);
    }
    const port = Number(hosted ? env.CARBON_BOAT_LISTEN_PORT : role === "api" ? new URL(config.url).port : env.CARBON_SPLIT_BILLING_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Choose a loopback port.");
    if (config.role === "setup") app = await setupService(config);
    else app = config.role === "api" ? await hostedApi(config) : await billingService(config);
    app.server.listen(port, "127.0.0.1");
    try { await once(app.server, "listening"); }
    catch (error) { await app.close(); throw error; }
  } else if (boat && role === "boat-worker") {
    const port = Number(env.CARBON_BOAT_PREVIEW_PORT);
    if (config.delivery && !(Number.isInteger(port) && port > 0 && port <= 65535)) throw new Error("Choose a preview port.");
    app = await privateBoatWorker({ ...config, approveBoat: env.CARBON_BOAT_APPROVE });
    if (config.delivery) {
      app.previewServer.listen(port, "127.0.0.1");
      try { await once(app.previewServer, "listening"); }
      catch (error) { await app.close(); throw error; }
    }
    app.failed.then(() => { process.exitCode = 1; });
  } else if (role === "worker") {
    const driver = await local();
    try { app = await privateWorker(config, driver); }
    catch (error) { await driver.close(); throw error; }
    app.failed.then(() => { process.exitCode = 1; });
  } else {
    if (!["status","migrate","erase"].includes(role) && !(boat && role === "boat-check") &&
        !(config.profile !== "rehearsal" && ["monitor","grant-monitor"].includes(role))) throw new Error("Unknown role.");
    app = await deployment(config);
    try {
      if (role === "boat-check") {
        console.log("Private Boat worker configuration verified. No lease or provider access.");
        return;
      }
      if (role === "grant-monitor") {
        await grantMonitor(app.store, config.deployment);
        return;
      }
      if (role === "monitor") {
        const path = env.CARBON_SPLIT_INVENTORY;
        const report = await app.report(path === undefined ? undefined : JSON.parse(await readFile(path, "utf8")));
        console.log(JSON.stringify(report));
        if (Object.keys(report.alerts).length) process.exitCode = 2;
        return;
      }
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
  console.log(`${boat ? "Private" : "Rehearsal"} ${role} ready`);
}

run().catch(() => {
  console.error("Cannot start split service. Check role, dedicated database, migration, secrets and worker ownership.");
  process.exitCode = 1;
});
