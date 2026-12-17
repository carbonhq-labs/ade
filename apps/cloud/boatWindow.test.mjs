import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { privateTaskDriver } from "./boat.mjs";
import { hostedAllocation } from "./boatInventory.mjs";
import { boatWindow, checkIncluded, supervisedBoat } from "./boatWindow.mjs";
import { betaConfigurations, buildContext } from "./cloudflare/configure.mjs";
import { environment, RoleProcess } from "./cloudflare/container.mjs";
import { settings } from "./cloudflare/image/start.mjs";
import { currentLimits, hostedFixture } from "./fixture-hosted.mjs";
import { leases } from "./leases.mjs";
import { now } from "./plans.mjs";

const deployment = "beta-test";
const teamId = randomUUID();
const window = { deployment, teamId, start: now() - 1, end: now() + 900 };
const limits = {
  teamId, keepGoing: { enabled: false, mode: "fail" }, wallet: { balanceDollars: 0 }, packBalanceSeconds: 0,
  nextStartDollars: 0, subscriptionRemainingSeconds: 4000, creditBalanceSeconds: 4000, hasSubscription: true,
  subscriptionStatus: "active", subscriptionCurrentPeriodEnd: new Date((window.end + 4000) * 1000).toISOString(),
  activeSandboxes: 0, canStart: true, startWindowFull: null,
  machineTypes: [{ type: "small", available: true }, { type: "default", available: true }],
};
const page = { sandboxes: [], pageInfo: { limit: 200, hasMore: false, nextCursor: null } };
const machine = randomUUID();
const vm = "bx_test";

test("beta configs have no scheduled starts and pin one worker-only, non-renewing window", async t => {
  const shared = {
    CARBON_SPLIT_NAME: deployment, CARBON_SPLIT_PROFILE: "boat", CARBON_SPLIT_URL: "https://cloud.example.test",
    CARBON_BOAT_DELIVERY: "1", CARBON_BOAT_PREVIEW_DOMAIN: "apps.other.test", CARBON_BOAT_POLAR_ORGANIZATION: randomUUID(),
    CARBON_BOAT_PROOF_PUBLIC_KEY: generateKeyPairSync("ed25519").publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    CARBON_BOAT_PLUS_PRODUCT: randomUUID(), CARBON_BOAT_PRO_PRODUCT: randomUUID(), CARBON_BOAT_MAX_PRODUCT: randomUUID(),
  };
  const configs = betaConfigurations(shared, { context: "context", build: "a".repeat(64) });
  assert(Object.values(configs).every(c => !c.triggers && !c.vars.BOAT_WINDOW));
  const DATABASE_TARGET = "db.example.test/beta";
  const role = { CARBON_DISPATCH_SECRET: randomUUID(), CARBON_WORKER_SECRET: randomUUID(),
    CARBON_ENCRYPTION_SECRET: randomUUID(), CARBON_BOAT_APPROVE: deployment,
    CARBON_SPLIT_DATABASE_URL: `postgresql://carbon_beta_test_worker:pass@${DATABASE_TARGET}?sslmode=verify-full` };
  const env = { ...configs["boat-worker"].vars, DATABASE_TARGET, BOAT_CREDENTIAL: randomUUID(),
    ROLE_ENV: JSON.stringify(role), BOAT_WINDOW: JSON.stringify(window) };
  const built = await environment(env);
  assert.deepEqual(JSON.parse(built.BOAT_WINDOW), window);
  assert(!built.ROLE_ENV.includes(teamId));
  assert.equal(settings("worker", built).BOAT_WINDOW, undefined);
  for (const value of [undefined, "{}", "null", "{", ...[{ teamId: "" }, { start: now() + 30 }, { end: now() },
    { deployment: "other" }, { end: window.start + 3601 }, { extra: 1 }].map(patch => JSON.stringify({ ...window, ...patch }))]) {
    assert.equal(await environment({ ...env, BOAT_WINDOW: value }), null);
  }
  assert.equal(await environment({ ...env, ROLE_ENV: JSON.stringify({ ...role, CARBON_BOAT_PUBLISH_APPROVE: deployment,
    CARBON_BOAT_APP_ID: "123", CARBON_BOAT_APP_SLUG: "test", CARBON_BOAT_APP_PRIVATE_KEY: "test" }) }), null);
  const state = new Map();
  state.put = state.set;
  const port = { fetch: async () => new Response(null, { status: 204,
    headers: { "x-carbon-instance": built.INSTANCE, "x-carbon-build": built.BUILD } }) };
  const container = {
    running: false, starts: 0,
    start() { this.running = true; this.starts++; },
    setInactivityTimeout() {},
    getTcpPort: () => port,
    signal(sig) { assert.equal(sig, 15); this.running = false; },
  };
  const wake = () => new RoleProcess(container, env, state).ready();
  assert.equal(await wake(), port);
  assert.equal(await wake(), port);
  t.mock.timers.enable({ apis: ["Date"], now: window.end * 1000 });
  assert.equal(await environment(env), null);
  assert.throws(() => settings("worker", built));
  assert.equal(await wake(), null);
  assert(!container.running);
  assert.equal(await wake(), null);
  assert.equal(container.starts, 1);
});

test("missing limits, wallet fallback and exhausted included time all fail closed", async () => {
  assert.deepEqual(boatWindow(JSON.stringify(window), deployment), window);
  checkIncluded(limits, window);
  for (const patch of [{ teamId: null }, { teamId: randomUUID() }, { keepGoing: { mode: "wallet", enabled: false } },
    { keepGoing: { mode: "invoice", enabled: true } }, { wallet: { balanceDollars: 1 } }, { subscriptionRemainingSeconds: 1000 },
    { subscriptionCurrentPeriodEnd: new Date().toISOString() }, { nextStartDollars: 0.01 }, { packBalanceSeconds: 1 },
    { startWindowFull: {} }, { machineTypes: [] }, ...Object.keys(limits).filter(k => k !== "activeSandboxes").map(k => ({ [k]: undefined }))]) {
    assert.throws(() => checkIncluded({ ...limits, ...patch }, window));
  }
  const driver = await privateTaskDriver(async () => {}, { boat: async () => JSON.stringify(limits) },
    { deployment, workerSecret: randomUUID(), boatWindow: window });
  assert.deepEqual(driver.sizes.filter(s => s.available).map(s => s.id), ["small"]);
  assert.equal(driver.operatingUntil, window.end);
  await driver.close();
});

test("spending rechecks ownership, inventory, policy and remaining TTL; expiry still allows verified cleanup", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: window.start * 1000 });
  let fleet = [], policy = limits, lost = false, loseAfterLimits = false;
  const commands = [];
  const boat = async (op, ...args) => {
    if (op === "list") return JSON.stringify({ ...page, sandboxes: fleet });
    if (op === "limits") {
      t.mock.timers.tick(2000);
      if (loseAfterLimits) lost = true;
      return JSON.stringify(policy);
    }
    commands.push([op, ...args]);
    if (op === "delete") fleet = [];
    return "";
  };
  const guard = async () => { if (lost) throw new Error("Lease lost"); };
  const allocation = hostedAllocation(boat, { deployment, workerSecret: randomUUID() });
  const send = supervisedBoat(boat, guard, allocation, window);
  const start = () => send("new", "--type", "small", "--ttl", "120");
  await assert.rejects(send("new", "--type", "large", "--ttl", "120"));
  await assert.rejects(send("new", "--type", "small", "--ttl", "1200"));
  await assert.rejects(send("resume", vm, "--ttl", "120"));
  loseAfterLimits = true;
  await assert.rejects(start(), /Lease lost/);
  lost = loseAfterLimits = false;
  assert.deepEqual(commands, []);
  await Promise.all([start(), assert.rejects(start(), /pending/)]);
  assert.deepEqual(commands, [["new", "--type", "small", "--ttl", "118"]]);
  const labels = { carbon_cloud: machine, carbon_allocation: allocation.label(machine).split("=")[1] };
  const row = { id: vm, access: "owner", state: "stopped", labels };
  fleet = [{ ...row, labels: { carbon_cloud: machine } }];
  await assert.rejects(send("resume", vm, "--ttl", "120"), /Unrecognized/);
  fleet = [row];
  await send("resume", vm, "--ttl", "120");
  fleet = [{ ...row, state: "running" }];
  await assert.rejects(start(), /active/);
  policy = { ...limits, activeSandboxes: 1, canStart: false };
  await send("extend", vm, "--ttl", "120");
  policy = { ...policy, keepGoing: { enabled: false, mode: "wallet" } };
  await assert.rejects(send("extend", vm, "--ttl", "120"), /wallet/);
  t.mock.timers.tick((window.end - now()) * 1000);
  for (const op of ["resume", "extend", "exec"]) await assert.rejects(send(op, vm, "--ttl", "60"), /Outside/);
  policy = { ...limits, canStart: false };
  await send("stop", vm, "--yes");
  await allocation.remove(machine, vm);
  assert.deepEqual(commands.slice(1), [["resume", vm, "--ttl", "118"], ["extend", vm, "--ttl", "118"],
    ["stop", vm, "--yes"], ["delete", vm, "--yes"]]);
});

test("after cutoff a saved ID still needs one signed owner match for stop, confirmation and removal", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: window.start * 1000 });
  const config = { deployment, workerSecret: randomUUID(), boatWindow: window };
  const labels = { carbon_cloud: machine, carbon_allocation: hostedAllocation(null, config).label(machine).split("=")[1] };
  const row = { id: vm, access: "owner", state: "running", labels };
  const m = { id: machine, provider: vm };
  let response, stopped = false;
  const mutations = [];
  const boat = async (op, ...args) => {
    if (op === "limits") return JSON.stringify(limits);
    if (op === "list") {
      assert.deepEqual(args, ["--all", "--json"]);
      return JSON.stringify(response);
    }
    if (op === "info") return JSON.stringify({ sandbox: { state: stopped ? "stopped" : "running" } });
    mutations.push([op, ...args]);
    if (op === "stop") stopped = true;
    if (op === "delete") response = page;
  };
  const driver = await privateTaskDriver(async () => {}, { boat }, config);
  t.mock.timers.tick((window.end - now()) * 1000);
  for (const sandboxes of [[{ ...row, access: "view" }], [{ ...row, labels: { carbon_cloud: machine } }],
    [{ ...row, labels: { ...labels, carbon_allocation: "0".repeat(64) } }],
    [{ ...row, labels: { ...labels, carbon_cloud: randomUUID() } }], [{ ...row, id: "bx_other" }],
    [row, { ...row, id: "bx_other" }], [row, row]]) {
    response = { ...page, sandboxes };
    for (const remove of [false, true]) await assert.rejects(driver.stop(m, remove), /inventory|allocation/);
  }
  response = { sandboxes: [row], pageInfo: { ...page.pageInfo, hasMore: true } };
  for (const remove of [false, true]) await assert.rejects(driver.stop(m, remove), /Incomplete/);
  response = page;
  await assert.rejects(driver.stop(m, false), /confirm/);
  assert.deepEqual(mutations, []);
  response = { ...page, sandboxes: [row] };
  await assert.rejects(driver.stop(m, false), /confirm/);
  response = { ...page, sandboxes: [{ ...row, state: "stopped", labels: { carbon_cloud: machine } }] };
  await assert.rejects(driver.stop(m, false), /allocation/);
  response = { ...page, sandboxes: [{ ...row, state: "archived" }] };
  await driver.stop(m, false);
  await driver.stop(m, true);
  await driver.stop(m, true);
  assert.deepEqual(mutations, [["stop", vm, "--yes"], ["delete", vm, "--yes"]]);
  await driver.close();
});

test("the database reservation cannot outlast the operator window", async () => {
  const w = { id: "w", period: 1, expires: window.end + 7200, verifiedUntil: window.end + 3600 };
  const store = { run: async () => {}, paid: () => ({ id: "plus", minutes: 10000 }), allowance: () => ({ reserved: 0 }) };
  const reserve = at => leases(store, { requiresVerifiedLease: true, operatingUntil: window.end }, randomUUID(), () => at)
    .reserve(w, { id: machine, weight: 1, size: "small" });
  assert.equal(await reserve(window.start), window.end);
  await assert.rejects(reserve(window.end - 59), /one minute/);
});

test("preflight uses only the operator login and read-only commands", async t => {
  const dir = await mkdtemp(join(tmpdir(), "beta-boat-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const check = async (enabled, rows = []) => {
    await writeFile(join(dir, "boat"), `#!/bin/sh
set -eu
test -z "\${CARBON_SPLIT_NAME:-}"
case "$*" in
  "billing --all --json --no-update") echo '${JSON.stringify({ limits, walletStatus: { balanceDollars: 0, autoTopUp: { enabled } } })}' ;;
  "list --all --json --no-update") echo '${JSON.stringify({ ...page, sandboxes: rows })}' ;;
  *) exit 1 ;;
esac`, { mode: 0o700 });
    const r = spawnSync(process.execPath, ["ops/check-boat-window.mjs"], {
      env: { HOME: dir, PATH: dir, CARBON_SPLIT_NAME: deployment }, input: JSON.stringify(window), encoding: "utf8",
    });
    assert(!(r.stdout + r.stderr).includes(teamId));
    return r.status;
  };
  assert.equal(await check(false), 0);
  assert.equal(await check(true), 1);
  assert.equal(await check(false, [{ id: vm, state: "stopped" }]), 1);
});

test("a fresh v7 worker restricts its catalog and releases the lease at the original cutoff",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
    const f = await hostedFixture({ delivery: {}, mail() {} });
    t.after(f.close);
    const original = f.transport.boat;
    f.transport.boat = (op, ...args) => op === "limits" ? JSON.stringify({ ...limits, currentLimits }) : original(op, ...args);
    const { store } = f.owner;
    const end = now() + 4;
    f.workerConfig.boatWindow = JSON.stringify({ ...window, deployment: f.workerConfig.deployment, end });
    await f.restart();
    assert.deepEqual((await store.one("SELECT available_sizes FROM split_runtime")).available_sizes, ["small"]);
    await new Promise(resolve => setTimeout(resolve, Math.max(0, end * 1000 - Date.now()) + 500));
    const runtime = await store.one("SELECT owner,expires FROM split_runtime");
    assert.equal(runtime.owner, null);
    assert.equal(runtime.expires, 0);
    await assert.rejects(f.restart(), /Outside/);
  });

test("the isolated worker image applies the controller window and shuts down without a second trigger",
  { skip: !process.env.CARBON_TEST_PG_SOCKET || process.env.CARBON_TEST_IMAGES !== "1", timeout: 45000 }, async t => {
    const f = await hostedFixture({ delivery: {}, deferWorker: true, mail() {} });
    t.after(f.close);
    const dir = await mkdtemp(join(tmpdir(), "beta-image-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const { build } = await buildContext(dir);
    const c = f.workerConfig;
    const [plus, pro, max] = c.polar.products;
    const role = {
      CARBON_SPLIT_PROFILE: "boat", CARBON_SPLIT_NAME: c.deployment, CARBON_SPLIT_URL: c.url,
      CARBON_BOAT_POLAR_ORGANIZATION: c.organizationId, CARBON_BOAT_PREVIEW_DOMAIN: c.previewDomain,
      CARBON_BOAT_PROOF_PUBLIC_KEY: c.proofKeys.publicKey, CARBON_BOAT_DELIVERY: "1", CARBON_BOAT_PREVIEW_PORT: "4722",
      CARBON_BOAT_PLUS_PRODUCT: plus, CARBON_BOAT_PRO_PRODUCT: pro, CARBON_BOAT_MAX_PRODUCT: max,
      CARBON_DISPATCH_SECRET: c.dispatchSecret, CARBON_ENCRYPTION_SECRET: c.encryptionSecret, CARBON_WORKER_SECRET: c.workerSecret,
      CARBON_BOAT_APPROVE: c.deployment, CARBON_SPLIT_DATABASE_URL: c.databaseUrl.replace(encodeURIComponent(process.env.CARBON_TEST_PG_SOCKET), "/pg"),
    };
    await writeFile(join(dir, "boat-cli"), `#!/bin/sh
set -eu
test -z "\${BOAT_WINDOW:-}"
case "$*" in
  "login --key-stdin --json") read -r key || test -n "$key" ;;
  "limits --all --json") echo '${JSON.stringify({ ...limits, currentLimits })}' ;;
  *) exit 1 ;;
esac`, { mode: 0o755 });
    const id = c.deployment + "-window";
    const env = { ROLE: "boat-worker", BUILD: build, INSTANCE: randomUUID(), ROLE_ENV: JSON.stringify(role),
      BOAT_CREDENTIAL: randomUUID(), BOAT_WINDOW: JSON.stringify({ ...window, deployment: c.deployment, end: now() + 12 }) };
    const child = spawn("docker", ["run", "--network=none", "--pull=never", "--rm", "--name", id,
      "-v", `${process.env.CARBON_TEST_PG_SOCKET}:/pg:ro`, "-v", `${dir}/boat-cli:/usr/local/bin/boat-cli:ro`,
      ...Object.keys(env).flatMap(key => ["-e", key]), "carbon-test-worker"], { env: { PATH: process.env.PATH, ...env } });
    t.after(() => { if (child.exitCode === null) spawnSync("docker", ["rm", "-f", id]); });
    const exit = once(child, "exit");
    const [ready] = await Promise.race([once(child.stdout, "data"), exit]);
    assert.equal(String(ready).trim(), "Private boat-worker ready");
    assert.deepEqual((await f.owner.store.one("SELECT available_sizes FROM split_runtime")).available_sizes, ["small"]);
    assert.deepEqual(await exit, [0, null]);
    assert.equal((await f.owner.store.one("SELECT expires FROM split_runtime")).expires, 0);
  });
