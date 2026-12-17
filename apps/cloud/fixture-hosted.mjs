import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { dirname } from "node:path";
import pg from "pg";
import { boatPolarFixture } from "./boatPolarFixture.mjs";
import { runStep } from "./boatSetupGuest.mjs";
import { local } from "./local.mjs";
import { checkGateway, probeServer } from "./runtime.mjs";
import { hostedApi } from "./splitApi.mjs";
import { deployment } from "./splitDeployment.mjs";
import { billingService } from "./splitProviders.mjs";
import { setupService } from "./splitSetup.mjs";
import { privateBoatWorker } from "./splitWorker.mjs";
import { secret } from "./store.mjs";

export const currentLimits = { activeSandboxes: 100, creationRatePerMinute: 12, creationRequestsPerHour: 60, creationRequestsPerDay: 200 };

export async function hostedFixture({ mail, manual = true, workflows = false, upgrade = false, delivery, createGuest = local,
  betaEmails, wrapServer, deferWorker = false }) {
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
    polar: { products: polar.products }, approveHosted: name, workflows, delivery: !!delivery, previewDomain: "apps.preview.test" };
  const dispatchSecret = secret(), workerSecret = secret(), identitySecret = secret(), encryptionSecret = secret();
  const services = [];
  async function listen(service, config) {
    services.push(service);
    wrapServer?.(service.server, config);
    service.server.listen(0, "127.0.0.1");
    await once(service.server, "listening");
    return `http://127.0.0.1:${service.server.address().port}`;
  }
  async function stop() {
    for (const service of services.splice(0).reverse()) {
      service.server?.closeAllConnections();
      await service.close();
    }
  }
  async function close() {
    try {
      await stop();
      await admin.query(`DROP DATABASE IF EXISTS ${name}`);
      for (const role of roles) await admin.query(`DROP ROLE IF EXISTS ${role}`);
    } finally { await admin.end(); }
  }
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    for (const role of roles) await admin.query(`CREATE ROLE ${role} LOGIN NOINHERIT`);
    const migration = { ...common, role: "migrate", databaseUrl: db(), dispatchSecret, workerSecret, identitySecret, encryptionSecret };
    if (upgrade) {
      const previous = await deployment({ ...migration, workflows: !!delivery, delivery: false });
      await previous.close();
    }
    const owner = await deployment(migration);
    services.push(owner);
    const apiConfig = { ...common, role: "api", databaseUrl: db("api"), dispatchSecret, identitySecret, billingUrl: url, mail };
    const setupConfig = { ...common, role: "setup", databaseUrl: db("setup"), encryptionSecret };
    const billingConfig = { ...common, role: "billing", databaseUrl: db("billing"), proofKeys: { publicKey, privateKey },
      billingUrl: url, polar };
    let api, apiService;
    async function startApi(betaMode) {
      if (apiService) {
        await apiService.close();
        services.splice(services.indexOf(apiService), 1);
      }
      if (betaEmails !== undefined) Object.assign(apiConfig, { betaEmails, betaMode, automationEvents: false });
      apiService = await hostedApi(apiConfig);
      api = await listen(apiService, apiConfig);
    }
    await startApi("login");
    const billing = await listen(await billingService(billingConfig), billingConfig);
    const setup = await listen(await setupService(setupConfig, async (endpoint, { headers }) => {
      if (endpoint === "https://api.anthropic.com/v1/models") {
        return new Response(null, { status: headers["x-api-key"] === "sk-ant-api-rejected" ? 401 : 200 });
      }
      if (!headers.authorization?.startsWith("Bearer ")) return new Response(null, { status: 401 });
      if (endpoint === "https://api.github.com/repos/studio/demo") return Response.json({ full_name: "studio/demo", default_branch: "main" });
      if (endpoint === "https://api.github.com/repos/studio/demo/branches/main") return Response.json({ name: "main", commit: { sha: "a".repeat(40) } });
      return new Response(null, { status: 404 });
    }), setupConfig);
    const guest = await (delivery?.createGuest ?? createGuest)();
    services.push(guest);
    const machines = new Map();
    let nextMachine = 0;
    const github = [];
    const sha = "b".repeat(40), baseSha = "a".repeat(40);
    const pr = { number: 1, title: "Example", state: "open", draft: false, labels: [], user: { login: "sam" },
      head: { sha }, base: { sha: baseSha, ref: "main", repo: { id: 1 } }, changed_files: 1 };
    function page(data) {
      const bytes = Buffer.from(JSON.stringify(data));
      return JSON.stringify({ stdout: `${bytes.length} ${bytes.toString("base64")}` });
    }
    const launches = [];
    const workerConfig = { ...common, role: "worker", databaseUrl: db("worker"), dispatchSecret,
      workerSecret, encryptionSecret, manual, approveBoat: name, publisher: delivery?.publisher, approvePublishing: name };
    const transport = {
      async github(url, { method }) {
        github.push(method);
        if (method !== "GET") return new Response(null, { status: 403 });
        if (url.includes("/files?")) return Response.json([{ filename: "demo.js", status: "modified" }]);
        if (url.includes("/pulls?")) return Response.json([pr]);
        if (url.endsWith("/pulls/1")) return Response.json(pr);
        return Response.json({ id: 1, full_name: "studio/demo", permissions: { pull: true } });
      },
      async boat(op, ...args) {
        if (op === "limits") return JSON.stringify({ currentLimits, machineTypes: [{ type: "small", available: true }] });
        if (op === "new") {
          const id = "bx_onboarding" + nextMachine++;
          const labels = Object.fromEntries(args.flatMap((arg, i) => arg === "--label" ? [args[i + 1].split("=")] : []));
          machines.set(id, { labels });
          return JSON.stringify({ event: "ready", id });
        }
        if (op === "list") {
          const sandboxes = [...machines].map(([id, { labels, stopped }]) =>
            ({ id, labels, access: "owner", state: stopped ? "stopped" : "running" }));
          const items = args[0] === "--all" ? sandboxes : sandboxes.filter(s => `carbon_cloud=${s.labels.carbon_cloud}` === args[1]);
          return JSON.stringify({ sandboxes: items, pageInfo: { hasMore: false, nextCursor: null, limit: 200 } });
        }
        if (op === "delete") {
          if (!machines.delete(args[0])) throw new Error("Unknown fixture machine");
          return;
        }
        const vm = machines.get(args[op === "files" ? 1 : 0]);
        if (op === "files" && args[3] === "/home/user/.carbon-gateway") vm.gateway = await readFile(args[2], "utf8");
        if (op === "info") return JSON.stringify({ sandbox: { state: vm.stopped ? "stopped" : "running",
          archiveAfter: new Date(Date.now() + 1800000).toISOString() } });
        if (op === "stop" || op === "resume") vm.stopped = op === "stop";
        if (op !== "exec") return;
        if (args.includes(checkGateway)) {
          const response = await fetch(vm.base + "/health", { headers: { authorization: `Bearer ${vm.gateway}` } });
          return JSON.stringify({ stdout: "e".repeat(64) + " " + await response.text() });
        }
        if (args.includes(probeServer)) return JSON.stringify({ stdout: "warm" });
        if (args.some(a => a.includes("def missing(port)"))) return JSON.stringify({ stdout: "[]" });
        if (args.some(a => a.includes("refs/review/head"))) return JSON.stringify({ stdout: `${sha}\n${baseSha}` });
        if (args.some(a => a.includes("def patch("))) return page(["", [{ patch: "@@ -1 +1 @@\n-old\n+new\n" }]]);
        if (args.some(a => a.includes("files.append([path"))) return page([baseSha, [["demo.js", null, "M"]]]);
        if (args.includes(runStep)) return JSON.stringify({ processId: 1 });
        if (args.includes("--status")) return JSON.stringify({ running: false, exitCode: 0 });
        if (args.some(arg => arg.includes("git remote set-url"))) return JSON.stringify({ stdout: `refs/heads/main\n${delivery?.baseSha ?? "a".repeat(40)}` });
        if (delivery && args.at(-1) === delivery.baseSha && args.at(-4) === "python3") {
          const stdout = execFileSync("python3", args.slice(-3), {
            env: { HOME: dirname(delivery.projects.get(args[0])), PATH: process.env.PATH }, encoding: "utf8",
          });
          return JSON.stringify({ stdout });
        }
        if (delivery && args.at(-1) === "node check.cjs") {
          execFileSync(process.execPath, ["check.cjs"], { cwd: delivery.projects.get(args[0]), env: {} });
          return JSON.stringify({ stdout: "passed" });
        }
      },
      openTunnel(vm, remote, port, reverse) {
        if (reverse) machines.get(vm).base = `http://127.0.0.1:${port}`;
        if (delivery && !reverse && remote === 3000) {
          const site = createServer((req, res) => {
            const label = execFileSync(process.execPath, ["-p", "require('./label.cjs')(2)"], { cwd: delivery.projects.get(vm), env: {} });
            res.end(label);
          }).listen(port, "127.0.0.1");
          return { exitCode: null, kill() { site.close(); this.exitCode = 0; } };
        }
        return { exitCode: null, kill() { this.exitCode = 0; } };
      },
      forward: async () => new Response(null, { status: 403 }),
      api: {
        async rpc() {},
        async initialize(_, m) {
          if (m.session) return m.session;
          launches.push({ repo: m.config.repositories[0].repo, branch: m.branch, setup: m.config.repositories[0].scripts?.initialize,
            variables: m.config.variables });
          return guest.start(delivery ? { ...m, onCheckout: undefined } : m, null, m.deadline, null, async () => {});
        },
        async chat(_, m, ...args) {
          const result = await guest.chat(m, ...args);
          if (m.kind === "review" && result.messages.at(-1)?.role === "assistant") {
            result.messages.at(-1).text = JSON.stringify({ findings: [{ path: "demo.js", line: 1, side: "RIGHT",
              severity: "high", confidence: "confirmed", category: "bug", body: "Example regression in the changed line." }] });
          }
          return result;
        },
        taskSignals: (_, ...args) => guest.taskSignals(...args),
        pulse: (_, ...args) => guest.pulse(...args),
      },
    };
    let worker;
    async function restart() {
      await worker?.close();
      worker = await privateBoatWorker(workerConfig, transport);
      services.push(worker);
      if (delivery) {
        wrapServer?.(worker.previewServer, workerConfig);
        worker.previewServer.listen(0, "127.0.0.1");
        await once(worker.previewServer, "listening");
      }
    }
    if (!deferWorker) await restart();
    return { get api() { return api; }, startApi, billing, setup, url, db, owner, get worker() { return worker; }, restart,
      github, launches, polar, transport, apiConfig, setupConfig, billingConfig, workerConfig, stop, close };
  } catch (error) { await close(); throw error; }
}
