import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { boatPolarFixture } from "./boatPolarFixture.mjs";
import { runStep } from "./boatSetupGuest.mjs";
import { local } from "./local.mjs";
import { checkGateway } from "./runtime.mjs";
import { hostedApi } from "./splitApi.mjs";
import { deployment } from "./splitDeployment.mjs";
import { billingService } from "./splitProviders.mjs";
import { setupService } from "./splitSetup.mjs";
import { privateBoatWorker } from "./splitWorker.mjs";
import { secret } from "./store.mjs";

export async function hostedFixture({ mail, manual = true }) {
  const socket = process.env.CARBON_TEST_PG_SOCKET;
  if (!socket?.startsWith("/") || process.env.BOAT_API_KEY) throw new Error("Use a disposable local cluster without live credentials.");
  const name = "host" + randomUUID().replaceAll("-", "");
  const admin = new pg.Client({ host: socket, database: "postgres" });
  const roles = ["api","setup","billing","worker"].map(role => `carbon_${name}_${role}`);
  const db = role => `postgres:///${name}?host=${encodeURIComponent(socket)}` + (role ? `&user=carbon_${name}_${role}` : "");
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const privateKey = keys.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
  const polar = boatPolarFixture();
  const url = "https://hosted.example.test";
  const common = { profile: "boat", deployment: name, url, proofKeys: { publicKey }, organizationId: polar.organizationId,
    polar: { products: polar.products }, approveHosted: name };
  const dispatchSecret = secret(), workerSecret = secret(), identitySecret = secret(), encryptionSecret = secret();
  const services = [];
  async function listen(service) {
    services.push(service);
    service.server.listen(0, "127.0.0.1");
    await once(service.server, "listening");
    return `http://127.0.0.1:${service.server.address().port}`;
  }
  async function close() {
    try {
      for (const service of services.reverse()) {
        service.server?.closeAllConnections();
        await service.close();
      }
      await admin.query(`DROP DATABASE IF EXISTS ${name}`);
      for (const role of roles) await admin.query(`DROP ROLE IF EXISTS ${role}`);
    } finally { await admin.end(); }
  }
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    for (const role of roles) await admin.query(`CREATE ROLE ${role} LOGIN NOINHERIT`);
    const owner = await deployment({ ...common, role: "migrate", databaseUrl: db(), dispatchSecret, workerSecret,
      identitySecret, encryptionSecret });
    services.push(owner);
    const apiConfig = { ...common, role: "api", databaseUrl: db("api"), dispatchSecret, identitySecret, billingUrl: url, mail };
    const setupConfig = { ...common, role: "setup", databaseUrl: db("setup"), encryptionSecret };
    const billingConfig = { ...common, role: "billing", databaseUrl: db("billing"), proofKeys: { publicKey, privateKey },
      billingUrl: url, polar };
    const api = await listen(await hostedApi(apiConfig));
    const billing = await listen(await billingService(billingConfig));
    const setup = await listen(await setupService(setupConfig, async (endpoint, { headers }) => {
      if (endpoint === "https://api.anthropic.com/v1/models") {
        return new Response(null, { status: headers["x-api-key"] === "sk-ant-api-rejected" ? 401 : 200 });
      }
      if (!headers.authorization?.startsWith("Bearer ")) return new Response(null, { status: 401 });
      if (endpoint === "https://api.github.com/repos/studio/demo") return Response.json({ full_name: "studio/demo", default_branch: "main" });
      if (endpoint === "https://api.github.com/repos/studio/demo/branches/main") return Response.json({ name: "main", commit: { sha: "a".repeat(40) } });
      return new Response(null, { status: 404 });
    }));
    const guest = await local();
    services.push(guest);
    let base, gateway, stopped;
    const launches = [];
    const worker = await privateBoatWorker({ ...common, role: "worker", databaseUrl: db("worker"), dispatchSecret,
      workerSecret, encryptionSecret, manual, approveBoat: name }, {
      async boat(op, ...args) {
        if (op === "limits") return JSON.stringify({ machineTypes: [{ type: "small", available: true }] });
        if (op === "new") return JSON.stringify({ event: "ready", id: "bx_onboarding" });
        if (op === "files" && args[3] === "/home/user/.carbon-gateway") gateway = await readFile(args[2], "utf8");
        if (op === "info") return JSON.stringify({ sandbox: { state: stopped ? "stopped" : "running",
          archiveAfter: new Date(Date.now() + 1800000).toISOString() } });
        if (op === "stop") stopped = true;
        if (op !== "exec") return;
        if (args.includes(checkGateway)) {
          const response = await fetch(base + "/health", { headers: { authorization: `Bearer ${gateway}` } });
          return JSON.stringify({ stdout: "e".repeat(64) + " " + await response.text() });
        }
        if (args.includes(runStep)) return JSON.stringify({ processId: 1 });
        if (args.includes("--status")) return JSON.stringify({ running: false, exitCode: 0 });
        if (args.some(arg => arg.includes("git remote set-url"))) return JSON.stringify({ stdout: `refs/heads/main\n${"a".repeat(40)}` });
      },
      openTunnel(vm, remote, port, reverse) {
        if (reverse) base = `http://127.0.0.1:${port}`;
        return { exitCode: null, kill() { this.exitCode = 0; } };
      },
      forward: async () => new Response(null, { status: 403 }),
      api: {
        async rpc() {},
        async initialize(_, m) {
          launches.push({ repo: m.config.repositories[0].repo, branch: m.branch, setup: m.config.repositories[0].scripts.initialize,
            variables: m.config.variables });
          return guest.start(m, null, m.deadline, null, async () => {});
        },
        chat: (_, ...args) => guest.chat(...args),
        taskSignals: (_, ...args) => guest.taskSignals(...args),
        pulse: (_, ...args) => guest.pulse(...args),
      },
    });
    services.push(worker);
    return { api, billing, setup, url, db, owner, worker, launches, polar, apiConfig, setupConfig, billingConfig, close };
  } catch (error) { await close(); throw error; }
}
