import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parseEnv } from "node:util";
import { buildContext, configurations } from "./cloudflare/configure.mjs";
import { environment, RoleProcess } from "./cloudflare/container.mjs";

const name = "beta-eu1";
const shared = {
  ...parseEnv(await readFile(new URL("ops/hosted.env.example", import.meta.url), "utf8")),
  CARBON_SPLIT_NAME: name,
  CARBON_BOAT_PROOF_PUBLIC_KEY: generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  CARBON_BOAT_POLAR_ORGANIZATION: randomUUID(),
  CARBON_BOAT_PLUS_PRODUCT: randomUUID(),
  CARBON_BOAT_PRO_PRODUCT: randomUUID(),
  CARBON_BOAT_MAX_PRODUCT: randomUUID(),
};
const image = { context: "context", build: "1".repeat(64) };
const configs = configurations(shared, image);
const keys = {
  "boat-api": ["IDENTITY_SECRET", "DISPATCH_SECRET"],
  "boat-billing": ["BOAT_POLAR_TOKEN", "BOAT_POLAR_WEBHOOK", "BOAT_PROOF_PRIVATE_KEY"],
  "boat-worker": ["DISPATCH_SECRET", "WORKER_SECRET", "ENCRYPTION_SECRET"],
  "boat-setup": ["ENCRYPTION_SECRET"],
};
const service = (role, changes = {}) => ({
  ...configs[role].vars,
  ROLE_ENV: JSON.stringify({
    ...Object.fromEntries(keys[role].map(key => ["CARBON_" + key, "b".repeat(40)])),
    [role === "boat-worker" ? "CARBON_BOAT_APPROVE" : "CARBON_BOAT_HOSTED_APPROVE"]: name,
    CARBON_SPLIT_DATABASE_URL: `postgres://carbon_beta_eu1_${role.slice(5)}@db.example.test/beta?sslmode=verify-full`,
    ...changes,
  }),
  ...role === "boat-api" ? { MAIL_TOKEN: randomUUID() } : {},
  ...role === "boat-worker" ? { BOAT_CREDENTIAL: randomUUID() } : {},
});

test("the production edge binds four private entrypoints with separate singleton containers", async () => {
  const { edge, ...roles } = configs;
  const preview = JSON.parse(await readFile(new URL("wrangler.jsonc", import.meta.url), "utf8"));
  assert.equal(preview.main, "worker.mjs");
  assert.equal(new Set(Object.values(configs).map(c => c.name)).size, 5);
  for (const config of Object.values(configs)) {
    assert.notEqual(config.name, preview.name);
    assert(!config.routes && !config.workers_dev && !config.preview_urls && !config.observability.enabled);
    assert(!config.vars.ACTIVATE && !config.vars.ROLE_ENV);
  }
  assert.equal(new Set(edge.ratelimits.map(r => r.namespace_id)).size, 3);
  assert.equal(edge.services.length, 4);
  for (const { binding, service: target, entrypoint } of edge.services) {
    const role = binding === "PREVIEW" ? "boat-worker" : "boat-" + binding.toLowerCase();
    assert.equal(entrypoint, "PrivateRole");
    const config = roles[role];
    assert.equal(config.name, target);
    assert.equal(config.containers[0].max_instances, 1);
    assert.equal(config.containers[0].constraints.jurisdiction, "eu");
    assert.equal(config.triggers?.crons[0], ["PREVIEW", "BILLING"].includes(binding) ? "* * * * *" : undefined);
    assert.equal(await environment(config.vars), null);
    const env = await environment(service(role));
    assert.equal(env.ROLE, role);
    assert.equal(!!env.MAIL_TOKEN, binding === "API");
    assert.equal(!!env.BOAT_CREDENTIAL, binding === "PREVIEW");
    const vars = JSON.parse(env.ROLE_ENV);
    assert.equal(vars.CARBON_BOAT_PREVIEW_PORT ?? vars.CARBON_BOAT_LISTEN_PORT,
      { API: "4719", BILLING: "4720", SETUP: "4721", PREVIEW: "4722" }[binding]);
  }
});

test("public configuration excludes role secrets, duplicate products and shared preview sites", () => {
  for (const change of [
    { CARBON_BOAT_APPROVE: name }, { CARBON_BOAT_POLAR_TOKEN: randomUUID() },
    { CARBON_SPLIT_PROFILE: "signin" }, { CARBON_BOAT_PREVIEW_DOMAIN: "preview.example.test" },
    { CARBON_SPLIT_URL: "http://cloud.example.test" }, { CARBON_BOAT_PROOF_PUBLIC_KEY: randomUUID() },
    { CARBON_BOAT_PRO_PRODUCT: shared.CARBON_BOAT_MAX_PRODUCT },
  ]) assert.throws(() => configurations({ ...shared, ...change }, image));
});

test("Wrangler gets an isolated build context even when Docker reads its Dockerfile from stdin", async t => {
  const dir = await mkdtemp(join(tmpdir(), "carbon-cf-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { context, build } = await buildContext(dir);
  assert.equal(await readFile(join(context, "carbon-build"), "utf8"), build);
  const entries = await readdir(context, { recursive: true });
  assert(entries.includes(join("apps", "cloud", "split.mjs")));
  assert(entries.includes(join("apps", "cloud", "cloudflare", "image", "start.mjs")));
  assert(!entries.some(p => /\.env|\.wrangler|node_modules|\.test\.|\.dev\.vars|fixture/.test(p)));
  assert.equal(configurations(shared, { context, build })["boat-worker"].containers[0].image_build_context, context);
});

function fixture(bindings = service("boat-billing")) {
  const calls = [];
  const port = {
    async fetch(input, options) {
      assert.equal(options.redirect, "manual");
      if (input === "http://container/__carbon_ready") {
        return new Response(null, { status: 204, headers: {
          "x-carbon-instance": container.env.INSTANCE, "x-carbon-build": container.env.BUILD,
        } });
      }
      calls.push(input);
      return new Response(null, { status: 204 });
    },
  };
  const container = {
    running: false, starts: 0, stops: 0,
    start({ env, enableInternet }) {
      assert(enableInternet);
      this.env = env;
      this.running = true;
      this.starts++;
    },
    getTcpPort(number) { assert.equal(number, 8080); return port; },
    setInactivityTimeout(ms) { assert(ms > 60_000); },
    signal(n) { assert.equal(n, 15); this.stops++; this.running = false; },
  };
  const health = new Map();
  health.put = health.set;
  return { process: new RoleProcess(container, bindings, health), calls, port, container, health };
}

const webhook = () => new Request("https://cloud.example.test/polar", {
  method: "POST", headers: { "x-carbon-host": "cloud.example.test", "webhook-id": "check" },
  body: '{"price": 2000}\n', redirect: "manual",
});

test("the scheduler and concurrent requests share a cold start, never a customer request", async () => {
  const { process, calls, container } = fixture();
  const [, first, second] = await Promise.all([process.ready(), process.fetch(webhook()), process.fetch(webhook())]);
  assert.equal(container.starts, 1);
  assert.equal(first.status, 204);
  assert.equal(second.status, 204);
  assert.equal(calls.length, 2);
  for (const request of calls) {
    assert.equal(request.url, "http://container/polar");
    assert.equal(request.headers.get("x-carbon-host"), "cloud.example.test");
    assert.equal(request.headers.get("webhook-id"), "check");
    assert.equal(await request.text(), '{"price": 2000}\n');
  }
  container.running = false;
  await process.ready();
  assert.equal(container.starts, 2);
  assert.equal(calls.length, 2);
});

test("missing approvals, misplaced credentials and stale configurations fail closed before dispatch", async () => {
  for (const bindings of [
    service("boat-worker", { CARBON_BOAT_APPROVE: "other" }),
    service("boat-api", { CARBON_SPLIT_URL: "https://other.example.test" }),
    service("boat-setup", { CARBON_BOAT_LISTEN_PORT: "80" }),
    service("boat-setup", { CARBON_IDENTITY_SECRET: randomUUID() }),
    service("boat-api", { CARBON_BOAT_POLAR_TOKEN: randomUUID() }),
    service("boat-billing", { CARBON_WORKER_SECRET: randomUUID() }),
    service("boat-worker", { CARBON_BOAT_PROOF_PRIVATE_KEY: randomUUID() }),
    service("boat-api", { CARBON_SPLIT_DATABASE_URL: "postgres://carbon_beta_eu1_worker@db.example.test/beta?sslmode=verify-full" }),
    service("boat-billing", { CARBON_SPLIT_DATABASE_URL: "postgres://db.example.test/beta?sslmode=disable" }),
    { ...service("boat-billing"), BOAT_CREDENTIAL: randomUUID() },
    { ...service("boat-api"), MAIL_TOKEN: "" },
    { ...service("boat-worker"), ROLE_ENV: "{" },
  ]) {
    const { process, calls, container } = fixture(bindings);
    assert.equal((await process.fetch(webhook())).status, 503);
    assert.equal(container.starts, 0);
    assert.equal(calls.length, 0);
  }
  const { process, calls, container, health } = fixture();
  await process.ready();
  const rotated = new RoleProcess(container, service("boat-billing", { CARBON_BOAT_POLAR_WEBHOOK: randomUUID() }), health);
  assert.equal((await rotated.fetch(webhook())).status, 503);
  assert.equal(container.stops, 1);
  assert.equal(calls.length, 0);
  await rotated.ready();
  assert.equal(container.starts, 2);
  await new RoleProcess(container, configs["boat-billing"].vars, health).ready();
  assert.equal(container.stops, 2);
});

test("an evicted controller accepts reordered settings but still fences credential changes", async t => {
  const bindings = service("boat-billing");
  const { process, container, health, calls } = fixture(bindings);
  const warn = t.mock.method(console, "warn", () => {});
  await process.ready();
  const reversed = values => Object.fromEntries(Object.entries(values).reverse());
  const settings = reversed(JSON.parse(bindings.ROLE_ENV));
  const reordered = { ...bindings, SHARED: reversed(bindings.SHARED), ROLE_ENV: JSON.stringify(settings) };
  assert.equal((await new RoleProcess(container, reordered, health).fetch(webhook())).status, 204);
  assert.equal(container.starts, 1);
  assert.equal(container.stops, 0);
  assert.equal(calls.length, 1);
  assert.equal(warn.mock.callCount(), 0);

  settings.CARBON_BOAT_POLAR_TOKEN = randomUUID();
  const rotated = { ...reordered, ROLE_ENV: JSON.stringify(settings) };
  assert.equal((await new RoleProcess(container, rotated, health).fetch(webhook())).status, 503);
  assert.equal(container.stops, 1);
  assert.equal(calls.length, 1);
  assert.deepEqual(warn.mock.calls.map(call => call.arguments), [["Stopping hosted role: settings changed"]]);
});

test("a stale image cannot serve a request even when it echoes the expected instance", async () => {
  const { process, calls, container } = fixture();
  await process.ready();
  container.env.BUILD = "2".repeat(64);
  assert.equal((await process.fetch(webhook())).status, 503);
  assert.equal(container.stops, 1);
  assert.equal(calls.length, 0);
});

test("a replacement gets its own boot grace after an unready container disappears", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { process, container, port } = fixture();
  port.fetch = async () => {
    t.mock.timers.tick(20_000);
    return new Response(null, { status: 503 });
  };
  const previous = globalThis.scheduler;
  globalThis.scheduler = { wait: async () => {} };
  t.after(() => { globalThis.scheduler = previous; });
  assert.equal(await process.ready(), null);
  container.running = false;
  t.mock.timers.tick(240_000);
  assert.equal(await process.ready(), null);
  assert.equal(container.starts, 2);
  assert.equal(container.stops, 0);
});

test("failed readiness survives object eviction, drains, escalates and backs off without replay", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const bindings = service("boat-billing");
  const { container, port, calls, health } = fixture(bindings);
  const original = port.fetch;
  const attempt = () => new RoleProcess(container, bindings, health).ready();
  const previous = globalThis.scheduler;
  globalThis.scheduler = { wait: async () => t.mock.timers.tick(20_000) };
  t.after(() => { globalThis.scheduler = previous; });
  port.fetch = async () => new Response(null, { status: 503 });
  container.signal = () => { container.stops++; };
  container.destroy = () => { container.running = false; };
  assert.equal(await attempt(), null);
  t.mock.timers.tick(60_000);
  assert.equal(await attempt(), null);
  assert.equal(container.stops, 1);
  assert(container.running);
  t.mock.timers.tick(31_000);
  assert.equal(await attempt(), null);
  assert(!container.running);
  assert.equal(await attempt(), null);
  assert.equal(container.starts, 1);
  t.mock.timers.tick(31_000);
  port.fetch = original;
  assert.equal(await attempt(), port);
  assert.equal(container.starts, 2);
  assert.equal(calls.length, 0);
});

test("an ambiguous upstream write is never retried", async () => {
  const { process, calls, port } = fixture();
  const send = port.fetch;
  port.fetch = async (...args) => {
    const response = await send(...args);
    if (calls.length) throw new Error("reply lost");
    return response;
  };
  await assert.rejects(process.fetch(webhook()), /reply lost/);
  assert.equal(calls.length, 1);
});
