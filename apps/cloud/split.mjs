import { once } from "node:events";
import { createPrivateKey } from "node:crypto";
import { readFile } from "node:fs/promises";
import { deployment, preflight } from "./splitDeployment.mjs";
import { grantMonitor, login } from "./splitRoles.mjs";
import { hostedApi } from "./splitApi.mjs";
import { cleanupBoatMachine, privateBoatWorker, privateWorker } from "./splitWorker.mjs";
import { local } from "./local.mjs";
import { plans, Refusal } from "./plans.mjs";
import { livePolar, sandbox } from "./billing.mjs";
import { billingService, resendVerification, verificationMail } from "./splitProviders.mjs";
import { setupService } from "./splitSetup.mjs";
import { githubPublisher } from "./publicationGithub.mjs";
import { invitedPair } from "./splitOnboarding.mjs";

process.umask(0o077);
const env = process.env;
const offline = import.meta.main && process.argv[2] === "preflight";
const role = import.meta.main ? process.argv[offline ? 3 : 2] : env.ROLE;
const signIn = env.CARBON_SPLIT_PROFILE === "signin";
const boat = signIn || env.CARBON_SPLIT_PROFILE === "boat";
const hosted = boat && ["boat-api","boat-billing","boat-setup"].includes(role);
const config = {
  role: hosted ? role.slice(5) : role === "grant-monitor" ? "status" : ["boat-check","boat-worker","boat-cleanup"].includes(role) ? "worker" : role,
  deployment: env.CARBON_SPLIT_NAME, profile: signIn ? "boat" : env.CARBON_SPLIT_PROFILE,
  databaseUrl: env.CARBON_SPLIT_DATABASE_URL, file: env.CARBON_SPLIT_FILE,
  url: env.CARBON_SPLIT_URL, dispatchSecret: env.CARBON_DISPATCH_SECRET,
  proofSecret: env.CARBON_PROOF_SECRET, identitySecret: env.CARBON_IDENTITY_SECRET,
  workerSecret: env.CARBON_WORKER_SECRET, encryptionSecret: env.CARBON_ENCRYPTION_SECRET,
  polar: { products: plans.map(p => "test-" + p.id) },
};

function hostedEnvironment() {
  const shared = ["SPLIT_PROFILE","SPLIT_NAME","SPLIT_DATABASE_URL","SPLIT_URL","BOAT_PROOF_PUBLIC_KEY",
    "BOAT_POLAR_ORGANIZATION","BOAT_WORKFLOWS","BOAT_DELIVERY","BOAT_PREVIEW_DOMAIN",
    ...plans.map(p => `BOAT_${p.id.toUpperCase()}_PRODUCT`)];
  const worker = ["DISPATCH_SECRET","WORKER_SECRET","ENCRYPTION_SECRET"];
  const roles = {
    migrate: [...worker, "IDENTITY_SECRET"], status: ["DISPATCH_SECRET"], "grant-monitor": ["DISPATCH_SECRET"],
    monitor: ["SPLIT_INVENTORY"], "boat-check": worker, "boat-cleanup": worker,
    "boat-api": ["DISPATCH_SECRET","IDENTITY_SECRET","BOAT_SENDMAIL"],
    "boat-billing": ["BOAT_POLAR_TOKEN","BOAT_POLAR_WEBHOOK","BOAT_PROOF_PRIVATE_KEY"],
    "boat-setup": ["ENCRYPTION_SECRET"],
    "boat-worker": [...worker,"BOAT_PREVIEW_PORT","BOAT_APP_ID","BOAT_APP_SLUG","BOAT_APP_PRIVATE_KEY"],
  };
  if (!boat || !Object.hasOwn(roles, role) || env.CARBON_BOAT_DELIVERY !== "1" || !env.CARBON_BOAT_POLAR_ORGANIZATION) {
    throw new Error("Use a hosted v7 role.");
  }
  const allowed = new Set([...shared, ...roles[role]].map(key => `CARBON_${key}`));
  if (signIn) {
    if (!["migrate", "boat-api"].includes(role)) throw new Error("Sign-in staging has no provider services.");
    allowed.add("CARBON_SIGNIN_EMAILS");
    if (role === "boat-api") allowed.add("CARBON_SIGNIN_RESEND_KEY");
    config.signInEmails = invitedPair(env.CARBON_SIGNIN_EMAILS);
  }
  if (hosted) allowed.add("CARBON_BOAT_LISTEN_PORT");
  if (!offline && hosted) allowed.add(signIn ? "CARBON_SIGNIN_APPROVE" : "CARBON_BOAT_HOSTED_APPROVE");
  if (!offline && role === "boat-worker") {
    allowed.add("CARBON_BOAT_APPROVE");
    allowed.add("CARBON_BOAT_PUBLISH_APPROVE");
  }
  if (!offline && role === "boat-cleanup") {
    for (const key of ["APPROVE", "TEAM", "WORKSPACE", "MACHINE", "PROVIDER", "VERIFIED", "CONFIRM"]) allowed.add("CARBON_BOAT_CLEANUP_" + key);
  }
  for (const key of Object.keys(env)) {
    if (env[key] && !allowed.has(key) && /^(CARBON_|POLAR_|GITHUB_APP_|BETTER_AUTH_|DESKTOP_ORIGIN$|ANTHROPIC_API_KEY$|GITHUB_TOKEN$|GH_TOKEN$)/.test(key)) {
      throw new Error("Use a clean role environment.");
    }
  }
  const db = new URL(config.databaseUrl);
  const socket = !db.hostname && db.searchParams.get("host")?.startsWith("/");
  const user = decodeURIComponent(db.username) || db.searchParams.get("user");
  if (!["postgres:","postgresql:"].includes(db.protocol) || !/^\/[^/]+$/.test(db.pathname) || db.pathname === "/postgres" ||
      (!db.hostname && !socket) || (db.hostname && db.searchParams.has("host")) || db.searchParams.getAll("host").length > 1 ||
      db.searchParams.getAll("user").length > 1 ||
      (db.username && db.searchParams.has("user")) || (!["migrate","status"].includes(config.role) && user !== login(config.deployment, config.role))) {
    throw new Error("Check the dedicated database and role.");
  }
  if (hosted || role === "boat-worker") {
    const port = Number(hosted ? env.CARBON_BOAT_LISTEN_PORT : env.CARBON_BOAT_PREVIEW_PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Check the loopback port.");
    return port;
  }
}

export async function run({ mail, betaMode, betaEmails, boatWindow, onBoatLimit, automationEvents = true, listen = (server, port) => server.listen(port, "127.0.0.1") } = {}) {
  if (role === "boat-cleanup" && (!import.meta.main || process.argv.length !== (offline ? 4 : 3))) {
    throw new Error("Use the exact cleanup command without additional arguments.");
  }
  if (boatWindow !== undefined && role !== "boat-worker") throw new Error("Keep the Boat window on the worker.");
  if ((betaMode !== undefined || betaEmails !== undefined) && (role !== "boat-api" || signIn)) {
    throw new Error("Keep beta access on the hosted API.");
  }
  if (signIn && env.CARBON_BOAT_DELIVERY !== "1") throw new Error("Use the hosted v7 schema for sign-in staging.");
  if (!signIn && (env.CARBON_SIGNIN_EMAILS || env.CARBON_SIGNIN_APPROVE || env.CARBON_SIGNIN_RESEND_KEY)) throw new Error("Keep staging separate.");
  if (signIn && (env.RESEND_API_KEY || (env.CARBON_SIGNIN_RESEND_KEY && env.CARBON_BOAT_SENDMAIL))) {
    throw new Error("Use one dedicated staging mail transport.");
  }
  if (env.BOAT_API_KEY || env.POLAR_ACCESS_TOKEN || env.POLAR_WEBHOOK_SECRET || env.PREVIEW_CODE || env.DATABASE_URL ||
      !["rehearsal","isolated","boat"].includes(config.profile)) throw new Error("Use a dedicated deployment.");
  if ((!hosted || role !== "boat-billing") && (env.CARBON_BOAT_POLAR_TOKEN || env.CARBON_BOAT_POLAR_WEBHOOK ||
      env.CARBON_BOAT_PROOF_PRIVATE_KEY)) throw new Error("Keep live credentials on the private billing service.");
  if (env.CARBON_BOAT_SENDMAIL && (!hosted || role !== "boat-api")) throw new Error("Keep mail on the hosted API.");
  if (env.GITHUB_APP_PRIVATE_KEY || env.GITHUB_APP_ID || env.GITHUB_APP_SLUG) throw new Error("Use a separate publishing App.");
  const port = offline || env.CARBON_BOAT_DELIVERY === "1" ? hostedEnvironment() : undefined;
  const publisher = { GITHUB_APP_ID: env.CARBON_BOAT_APP_ID, GITHUB_APP_SLUG: env.CARBON_BOAT_APP_SLUG,
    GITHUB_APP_PRIVATE_KEY: env.CARBON_BOAT_APP_PRIVATE_KEY };
  if (Object.values(publisher).some(Boolean) || env.CARBON_BOAT_PUBLISH_APPROVE) {
    if (!boat || role !== "boat-worker" || env.CARBON_BOAT_DELIVERY !== "1" ||
        (!offline && env.CARBON_BOAT_PUBLISH_APPROVE !== config.deployment) || !Object.values(publisher).every(Boolean)) {
      throw new Error("Use a dedicated, approved publishing worker.");
    }
    const key = createPrivateKey(publisher.GITHUB_APP_PRIVATE_KEY.replaceAll("\\n", "\n"));
    if (key.asymmetricKeyType !== "rsa" || key.asymmetricKeyDetails.modulusLength < 2048 ||
        !/^[1-9]\d*$/.test(publisher.GITHUB_APP_ID) || !/^[a-z0-9][a-z0-9-]*$/.test(publisher.GITHUB_APP_SLUG)) {
      throw new Error("Check the publishing App.");
    }
    config.publisher = githubPublisher(publisher);
    config.approvePublishing = env.CARBON_BOAT_PUBLISH_APPROVE;
  }
  if (boat) {
    if ((!hosted && !["boat-check","boat-worker","boat-cleanup","migrate","status","monitor","grant-monitor"].includes(role)) ||
        env.CARBON_PROOF_PUBLIC_KEY || env.CARBON_SPLIT_BILLING_PORT || env.CARBON_SPLIT_SENDMAIL ||
        plans.some(p => env[`CARBON_SPLIT_${p.id.toUpperCase()}_PRODUCT`])) throw new Error("Keep rehearsal settings separate.");
    config.proofKeys = { publicKey: env.CARBON_BOAT_PROOF_PUBLIC_KEY };
    config.polar.products = plans.map(p => env[`CARBON_BOAT_${p.id.toUpperCase()}_PRODUCT`]);
    config.organizationId = env.CARBON_BOAT_POLAR_ORGANIZATION;
    config.workflows = env.CARBON_BOAT_WORKFLOWS === "1";
    config.delivery = env.CARBON_BOAT_DELIVERY === "1";
    config.previewDomain = env.CARBON_BOAT_PREVIEW_DOMAIN;
    if (hosted) {
      config.approveHosted = signIn ? env.CARBON_SIGNIN_APPROVE : env.CARBON_BOAT_HOSTED_APPROVE;
      if (role !== "boat-setup") config.billingUrl = config.url;
      if (role === "boat-api") config.mail = mail ?? (env.CARBON_SIGNIN_RESEND_KEY
        ? resendVerification(env.CARBON_SIGNIN_RESEND_KEY, config.signInEmails)
        : verificationMail(env.CARBON_BOAT_SENDMAIL ?? ""));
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
  if (offline) {
    const pins = preflight(config);
    console.log(JSON.stringify({ role, version: 7, pins, port, publisherConfigured: !!config.publisher, offline: true }));
    return;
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
    else app = config.role === "api" ? await hostedApi({ ...config, betaMode, betaEmails, automationEvents }) : await billingService(config);
    try { listen(app.server, port); await once(app.server, "listening"); }
    catch (error) { await app.close(); throw error; }
  } else if (boat && role === "boat-cleanup") {
    await cleanupBoatMachine({ ...config, approveCleanup: env.CARBON_BOAT_CLEANUP_APPROVE }, {
      teamId: env.CARBON_BOAT_CLEANUP_TEAM, verified: env.CARBON_BOAT_CLEANUP_VERIFIED,
      workspace: env.CARBON_BOAT_CLEANUP_WORKSPACE, machine: env.CARBON_BOAT_CLEANUP_MACHINE,
      provider: env.CARBON_BOAT_CLEANUP_PROVIDER, confirm: env.CARBON_BOAT_CLEANUP_CONFIRM,
    });
    console.log("Stopped disk absent. Machine marked deleted.");
    return;
  } else if (boat && role === "boat-worker") {
    const port = Number(env.CARBON_BOAT_PREVIEW_PORT);
    if (config.delivery && !(Number.isInteger(port) && port > 0 && port <= 65535)) throw new Error("Choose a preview port.");
    app = await privateBoatWorker({ ...config, boatWindow, approveBoat: env.CARBON_BOAT_APPROVE }, { onLimit: onBoatLimit });
    if (config.delivery) {
      try { listen(app.previewServer, port); await once(app.previewServer, "listening"); }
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

if (import.meta.main) run().catch(error => {
  if (role === "boat-cleanup") console.error("Cleanup not confirmed.", error instanceof Refusal ? error.message : "Check role settings, database and inventory.");
  else console.error("Cannot start split service. Check role, dedicated database, migration, secrets and worker ownership.");
  process.exitCode = 1;
});
