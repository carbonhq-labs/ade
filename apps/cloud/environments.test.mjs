import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { service } from "./service.mjs";
import { availableFleet } from "./boat.mjs";
import { now, secret } from "./store.mjs";

const main = { repo: "org/repo", branch: "main", lazy: false, scripts: { initialize: "install" },
  commands: [{ name: "Test", command: "pnpm test", timeout: 1200 }] };
const lazy = { repo: "org/tools", branch: "tools", lazy: true };
async function fixture(t, options = {}) {
  const host = process.env.CARBON_TEST_PG_SOCKET;
  let databaseUrl, drop;
  if (host) {
    assert(host.startsWith("/"));
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const name = "env_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + name);
    databaseUrl = "postgres:///" + name + "?host=" + encodeURIComponent(host);
    drop = async () => { await admin.query("DROP DATABASE " + name); await admin.end(); };
  }
  const f = { starts: [], deleted: [], vms: new Set(), commands: [], sha: "a".repeat(40), renewals: [] };
  const driver = {
    setup: true, requiresModel: !options.disabled,
    async github(url) {
      if (url.endsWith("/branches/main")) return Response.json({ name: "main", commit: { sha: f.sha } });
      throw new Error("Unexpected GitHub route");
    },
    async start(m, repo, deadline, credential, save) {
      const { config } = m;
      f.starts.push({ id: m.id, kind: m.kind, creator: m.creator, config, deadline });
      await save("bx_" + randomUUID());
      f.vms.add(m.provider);
      await config.log("Started " + (config.build ?? "machine"));
      if (config.build === "verify" && f.failVerify) throw new Error("Private provider error");
      if (!config.build && config.restore && f.badRestore) throw Object.assign(new Error("Stale"), { restoreFailed: true });
      if (config.build === "bake" && f.duringBake) await f.duringBake(config);
      return "session";
    },
    async renew(m, deadline) { f.renewals.push(deadline); },
    async stop(m) { f.vms.delete(m.provider); },
    async removeSnapshot(name) { f.deleted.push(name); },
    async startJob(m, command) { f.commands.push(command); return "10"; },
    async jobStatus() { return { running: true }; },
    async cancelJob() {},
    ...options,
  };
  const config = { file: ":memory:", databaseUrl, url: "http://127.0.0.1:4719", origins: ["tauri://localhost"],
    authSecret: secret(), driver, polar: {} };
  const app = await service(config);
  t.after(async () => { await app.close(); await drop?.(); });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const { store } = app;
  const post = (action, body, token) => fetch(`http://127.0.0.1:${app.server.address().port}/${action}`, {
    method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: "tauri://localhost",
      ...(token && { authorization: "Bearer " + token }) },
  });
  let workspace, project;
  async function signup(name) {
    const res = await post("api/auth/sign-up/email", { name, email: name + "@example.test", password: secret() });
    assert.equal(res.status, 200);
    const token = res.headers.get("set-auth-token");
    const { user } = await res.json();
    const call = async (action, data = {}, status = 200) => {
      const response = await post(action, { workspace, project, ...data }, token);
      const result = await response.json();
      assert.equal(response.status, status, `${action}: ${response.status} ${result.message ?? ""}`);
      return result;
    };
    return { ...user, call };
  }
  const owner = await signup("owner");
  const guest = await signup("guest");
  workspace = (await owner.call("workspace", { name: "Team" })).id;
  await store.run("UPDATE workspaces SET plan='plus',period=?,expires=?", now(), now() + 86400);
  await store.run("INSERT INTO members VALUES(?,?)", workspace, guest.id);
  project = (await owner.call("project", { repo: main.repo, audience: "workspace" })).id;
  const setup = await owner.call("projectSetup", { edit: "save", expected: 0, repositories: [main, lazy], snapshots: true });
  if (!options.disabled) {
    await owner.call("connect", { provider: "github", key: secret() });
    for (const user of [owner, guest]) await user.call("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
  }
  const w = await store.access(workspace, owner.id);
  const task = { project, size: "small", kind: "task", name: "Check the project" };
  const build = async (mode, requestId = randomUUID()) => {
    const { id } = await owner.call("projectBuild", { mode, requestId, size: "small", harness: "claude_code", version: setup.version });
    await app.builds.close();
    return (await owner.call("projectSetup")).builds.find(b => b.id === id);
  };
  return Object.assign(f, { owner, guest, app, store, w, workspace, project, build, task, driver });
}

test("tests restore separately, activation is conditional, failures preserve the last good snapshot and retries are idempotent", async t => {
  const f = await fixture(t);
  const { call } = f.owner;
  await call("projectConfig", { edit: "variable", name: "APP", value: "private-canary" });
  const request = randomUUID();
  assert.equal((await f.build("test", request)).state, "verified");
  assert.equal((await f.build("test", request)).state, "verified");
  assert.deepEqual(f.starts.map(s => s.config.build), ["bake", "verify"]);
  assert.notEqual(f.starts[0].id, f.starts[1].id);
  assert.deepEqual(f.starts[0].config.variables, {});
  assert.equal(f.starts[1].config.restore, true);
  assert.equal(f.starts[0].config.repositories.length, 1);
  assert.deepEqual(f.deleted, [f.starts[0].config.snapshot]);
  assert.equal(f.vms.size, 0);
  assert.equal((await call("overview")).workspaces[0].machines.length, 0);
  assert.equal((await f.store.all("SELECT * FROM usage")).length, 2);
  const active = await f.build("activate");
  assert.equal(active.state, "active");
  f.failVerify = true;
  const failed = await f.build("activate");
  assert.equal(failed.state, "failed");
  assert(!JSON.stringify(failed).includes("Private provider error"));
  assert.equal(f.vms.size, 0);
  await call("create", { ...f.task, repositories: [lazy.repo] });
  assert.equal(f.starts.at(-1).config.buildId, active.id);
  assert.equal(f.starts.at(-1).config.variables.APP, "private-canary");
  await f.guest.call("create", f.task);
  assert(!f.starts.at(-1).config.restore);
  assert.deepEqual((await f.guest.call("projectSetup")).builds, []);
  await call("create", { ...f.task, audience: "workspace" });
  assert(!f.starts.at(-1).config.restore);
  f.badRestore = true;
  const count = f.vms.size;
  await call("create", f.task);
  assert.equal(f.vms.size, count + 1);
  assert.deepEqual(f.starts.slice(-2).map(s => s.config.buildId), [active.id, active.id]);
  assert.equal(f.starts.at(-1).config.restore, false);
  assert.equal((await call("projectSetup")).builds.find(b => b.id === active.id).state, "stale");
});

test("hourly branch checks and platform identity prevent stale reuse; changed setup cannot win a late promotion", async t => {
  const f = await fixture(t);
  const { call } = f.owner;
  const active = await f.build("activate");
  f.driver.imageRevision = "ubuntu-next";
  await call("create", f.task);
  assert(!f.starts.at(-1).config.restore);
  delete f.driver.imageRevision;
  f.sha = "b".repeat(40);
  await f.store.run("UPDATE project_builds SET due=0");
  await f.app.builds.tick(f.app.fleet);
  assert.equal((await call("projectSetup")).builds.find(b => b.id === active.id).state, "stale");
  assert(f.deleted.includes(f.starts[0].config.snapshot));
  f.duringBake = () => call("projectSetup", { edit: "save", expected: 1, repositories: [main], snapshots: true });
  assert.equal((await f.build("activate")).state, "failed");
  assert.equal((await f.store.all("SELECT id FROM project_builds WHERE state='active'")).length, 0);
});

test("personal setup survives migration, task variables expire and remain private, and reviews get only shared values", async t => {
  const f = await fixture(t);
  const { call } = f.owner;
  const variable = { edit: "variable", name: "API", shared: true, value: "shared-canary" };
  await call("projectConfig", variable);
  await call("projectConfig", { ...variable, shared: false, value: "owner-canary" });
  await call("projectConfig", { edit: "setup", setup: "private-init", startup: "private-start", snapshots: false });
  await call("projectConfig", { edit: "mcp", name: "docs", url: "https://example.test/mcp" });
  const { id } = await call("create", { ...f.task, audience: "workspace", variables: { API: "task-canary" }, repositories: [lazy.repo] });
  const config = f.starts.at(-1).config;
  assert.equal(config.variables.API, "task-canary");
  assert.equal(config.repositories[0].scripts.initialize, "install\nprivate-init");
  assert.equal(config.repositories[0].startup[0].command, "private-start");
  assert.equal(config.repositories[1].repo, lazy.repo);
  const view = await call("machineSetup", { id });
  assert.deepEqual(view.variables, ["API"]);
  assert.deepEqual(view.commands, [{ repo: main.repo, name: "Test", timeout: 1200 }]);
  assert(!JSON.stringify([view, await f.store.all("SELECT * FROM project_config")]).includes("canary"));
  await f.guest.call("machineSetup", { id }, 403);
  await f.guest.call("taskVariable", { id, name: "API", remove: true }, 403);
  await call("taskVariable", { id, name: "PATH", value: "unsafe" }, 400);
  await call("jobStart", { id, requestId: randomUUID(), repo: main.repo, name: "Test", command: "forged" });
  assert(!f.commands[0].includes("forged"));
  assert(f.commands[0].includes(Buffer.from("pnpm test").toString("base64")));
  await call("taskVariable", { id, name: "API", remove: true });
  assert.equal(f.vms.size, 0);
  await call("resume", { id });
  assert.equal(f.starts.at(-1).config.variables.API, "owner-canary");
  assert(f.starts.at(-1).config.reload);
  await call("taskVariable", { id, name: "API", value: "expires", ttl: 60 });
  await call("resume", { id });
  const at = Date.now();
  t.mock.method(Date, "now", () => at + 61000);
  await f.app.fleet.sweep();
  assert.equal(f.vms.size, 0);
  await call("resume", { id });
  assert.equal(f.starts.at(-1).config.variables.API, "owner-canary");
  await call("projectConfig", { ...variable, shared: false, remove: true });
  assert.equal(f.vms.size, 0);
  await f.app.fleet.review(f.w, f.owner, f.task);
  const review = f.starts.at(-1).config;
  assert.deepEqual(review.variables, { API: "shared-canary" });
  assert.equal(review.repositories[0].scripts.initialize, "install");
  assert.deepEqual(review.servers, []);
  await f.guest.call("create", { ...f.task, kind: "atom" });
  assert.deepEqual(f.starts.at(-1).config.variables, { API: "shared-canary" });
  assert.equal(f.starts.at(-1).config.repositories.length, 1);
});

test("setup builds renew through the shared allowance, and project schedules run the same recipe", async t => {
  const f = await fixture(t);
  const { call } = f.owner;
  let at = Date.now();
  t.mock.method(Date, "now", () => at);
  f.duringBake = async config => {
    at += 1600 * 1000;
    await config.checkpoint();
    at += 600 * 1000;
  };
  assert.equal((await f.build("activate")).state, "active");
  assert.equal(f.renewals.length, 1);
  assert.deepEqual(await f.store.allowance(f.w), { used: 2200, reserved: 2200 });
  const job = await call("scheduleCreate", { name: "Daily", interval: 900, cap: 1, size: "small", harness: "claude_code",
    provider: "anthropic", prompt: "Check status" });
  await call("scheduleRun", job);
  assert.equal(f.starts.at(-1).config.version, 1);
  assert(f.starts.at(-1).config.restore);
});

test("preview and demo cannot provision builds and the monorepo recipe is valid", async t => {
  for (const driver of [{ disabled: true }, { simulated: true }]) {
    const f = await fixture(t, driver);
    const file = JSON.parse(await readFile(new URL("../../.carbon/setup.json", import.meta.url), "utf8"));
    const { format_version, ...recipe } = file;
    assert.equal(format_version, 1);
    await f.owner.call("projectSetup", { edit: "save", expected: 1, repositories: [{ ...main, ...recipe }], snapshots: true });
    await f.owner.call("projectBuild", { mode: "test" }, 503);
    assert.equal(f.starts.length, 0);
  }
});

test("missing or revoked Boat snapshot access blocks a build before reserving minutes, not ordinary setup", async t => {
  const limits = features => availableFleet(async (...args) => {
    assert.deepEqual(args, ["limits", "--all", "--json"]);
    return JSON.stringify({ machineTypes: [{ type: "small", available: true }], features });
  });
  const fleet = await limits([{ key: "savedSnapshots", available: false }]);
  assert.equal(fleet.savedSnapshots, false);
  assert.equal((await limits()).savedSnapshots, false);
  assert.equal((await limits([{ key: "savedSnapshots", available: true }])).savedSnapshots, true);
  for (const driver of [fleet, { savedSnapshots: true, checkSnapshots: async () => false }]) {
    const f = await fixture(t, driver);
    const { call } = f.owner;
    assert.equal((await call("overview")).setupBuilds, driver.savedSnapshots);
    await call("projectBuild", { requestId: randomUUID(), mode: "test", version: 1, size: "small", harness: "claude_code" }, 409);
    assert.equal(f.starts.length, 0);
    assert.equal((await f.store.allowance(f.w)).reserved, 0);
    await call("create", f.task);
    assert.equal(f.starts[0].config.restore, false);
    assert.equal(f.starts[0].config.repositories[0].scripts.initialize, "install");
  }
});
