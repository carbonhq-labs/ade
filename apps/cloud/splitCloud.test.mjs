import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, readdir, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { backup } from "node:sqlite";
import { betterAuth } from "better-auth";
import pg from "pg";
import { deployment, signInConfig } from "./splitDeployment.mjs";
import { hostedApi } from "./splitApi.mjs";
import { privateWorker } from "./splitWorker.mjs";
import { connections } from "./connections.mjs";
import { now, secret } from "./store.mjs";
import { fixturePolar } from "./fixture-polar.mjs";
import { service } from "./service.mjs";
import { boatDriver } from "./boat.mjs";

const create = "/api/v1/tasks";
const usage = "/api/v1/usage";
const receipt = body => "/api/v1/requests/" + body.requestId;
const message = () => ({ requestId: randomUUID(), prompt: "Private queued request" });

async function fixture(t, { unverified = false, unpaid = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "split-"));
  let app, host, worker, drop;
  t.after(async () => {
    try { await worker?.close(); }
    finally {
      await host?.close();
      await app?.close();
      await drop?.();
      await rm(dir, { recursive: true, force: true });
    }
  });
  const listener = createServer().listen(0, "127.0.0.1");
  await once(listener, "listening");
  const port = listener.address().port;
  const url = `http://127.0.0.1:${port}`;
  await new Promise(resolve => listener.close(resolve));
  const polar = fixturePolar(url);
  const db = {};
  const socket = process.env.CARBON_TEST_PG_SOCKET;
  if (socket) {
    assert(socket.startsWith("/"));
    const admin = new pg.Client({ host: socket, database: "postgres" });
    await admin.connect();
    const name = "split_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + name);
    db.databaseUrl = "postgres:///" + name + "?host=" + encodeURIComponent(socket);
    drop = async () => {
      try { await admin.query("DROP DATABASE " + name); }
      finally { await admin.end(); }
    };
  } else db.file = join(dir, "drill.sqlite");
  const common = { ...db, profile: "rehearsal", deployment: "split-test", url,
    dispatchSecret: secret(), proofSecret: secret(), polar: { products: polar.products } };
  const apiConfig = { ...common, identitySecret: secret(), role: "api", polar };
  const workerConfig = { ...common, workerSecret: secret(), encryptionSecret: secret(), role: "worker", manual: true };
  const migration = { ...workerConfig, identitySecret: apiConfig.identitySecret, role: "migrate" };
  app = await deployment(migration);
  const { store } = app;
  const auth = betterAuth({ ...signInConfig(store, migration), emailAndPassword: { enabled: true } });
  const login = { email: "owner@example.test", password: secret() };
  const { user } = await auth.api.signUpEmail({ body: { name: "Owner", ...login } });
  const setVerified = flag => store.run(`UPDATE "user" SET "emailVerified"=? WHERE id=?`, store.postgres ? flag : Number(flag), user.id);
  if (!unverified) await setVerified(true);
  const { id: workspace } = await store.create("Drill", user.id);
  const project = randomUUID();
  await store.run("INSERT INTO projects VALUES(?,?,?,'','private')", project, workspace, user.id);
  const models = await connections(store, migration.encryptionSecret);
  const version = await models.save(user.id, "anthropic", "sk-ant-api-" + secret());
  const customer = { external_id: workspace, id: randomUUID(), active_subscriptions: [{
    id: randomUUID(), product_id: polar.products[0], amount: 2000, currency: "usd", status: "active",
    recurring_interval: "month", current_period_start: new Date().toISOString(),
    current_period_end: new Date(Date.now() + 30 * 86400000).toISOString(),
  }] };
  polar.customers.set(workspace, customer);
  const driver = {
    simulated: true, requiresModel: true,
    async start(m, repo, deadline, key, save) {
      f.started.push(m.id);
      await save("bx_" + randomUUID());
      await f.starting?.();
      const session = randomUUID();
      await m.beforeInitialSend(session);
      f.sent.push(m.prompt);
      return session;
    },
    async chat(m, prompt) {
      await m.beforeReply?.();
      f.sent.push(prompt);
      if (f.lost) throw new Error("private guest details");
      return { messages: [] };
    },
    async stop(m, remove) { f.stopped.push({ id: m.id, remove }); },
  };
  const f = { ...app, dir, db, apiConfig, workerConfig, migration, driver, user, workspace, project, polar, customer, login,
    started: [], sent: [], stopped: [], setVerified };
  async function startHost() {
    await host?.close();
    host = await hostedApi(apiConfig);
    host.server.listen(port, "127.0.0.1");
    await once(host.server, "listening");
  }
  async function startWorker() {
    await worker?.close();
    worker = await privateWorker(workerConfig, driver);
    return worker;
  }
  const post = (path, body, token, headers = {}) => fetch(url + path, {
    method: body ? "POST" : "GET", body: body && (typeof body === "string" ? body : JSON.stringify(body)),
    headers: { "content-type": "application/json", connection: "close", ...(token && { authorization: "Bearer " + token }), ...headers },
    signal: AbortSignal.timeout(10000),
  });
  async function deliver(event = polar.signed(customer), status = 200) {
    const res = await post("/polar", event.body, null, event.headers);
    assert.equal(res.status, status);
    return event;
  }
  async function signIn(expected = 200) {
    const res = await post("/api/auth/sign-in/email", login, null, { origin: url });
    assert.equal(res.status, expected);
    f.session = res.headers.get("set-auth-token");
  }
  async function call(path, data, expected = 200, token = f.token) {
    const res = await post(path, data, token);
    const body = await res.json();
    assert.equal(res.status, expected, `${path}: ${res.status} ${body.message ?? ""}`);
    return body;
  }
  async function mint() {
    const result = await call("/apiKeyCreate", { workspace, project, scopes: ["tasks:create","tasks:reply","tasks:events","usage:read"],
      name: "Rehearsal", days: 1, harness: "claude_code", modelProvider: "anthropic", size: "small", dailyLimit: 10,
      consent: { model: version, github: null, weight: 1, copy: null, branch: "", setup: 0 } }, 200, f.session);
    f.token = result.token;
    f.key = result.key;
  }
  await startHost();
  if (!unpaid) f.delivery = await deliver();
  if (!unverified) {
    await signIn();
    if (!unpaid) await mint();
  }
  return Object.assign(f, { call, post, deliver, signIn, mint, startWorker, startHost,
    async stopHost() { await host.close(); host = null; } });
}

async function launch(config) {
  const { role } = config;
  const env = {
    PATH: process.env.PATH, USER: process.env.USER, PGPORT: process.env.PGPORT,
    CARBON_SPLIT_NAME: config.deployment, CARBON_SPLIT_PROFILE: config.profile,
    CARBON_SPLIT_URL: config.url, CARBON_SPLIT_FILE: config.file, CARBON_SPLIT_DATABASE_URL: config.databaseUrl,
    CARBON_DISPATCH_SECRET: config.dispatchSecret, CARBON_PROOF_SECRET: config.proofSecret,
    CARBON_IDENTITY_SECRET: config.identitySecret, CARBON_ENCRYPTION_SECRET: config.encryptionSecret,
    CARBON_WORKER_SECRET: config.workerSecret,
  };
  const child = spawn(process.execPath, ["split.mjs", role], { env, stdio: ["ignore", "pipe", "ignore"], timeout: 30000 });
  const exit = once(child, "exit");
  try {
    const ready = await Promise.race([once(child.stdout, "data"), exit]);
    assert.equal(String(ready[0]), `Rehearsal ${role} ready\n`);
  } catch (error) {
    child.kill();
    await exit;
    throw error;
  }
  return async () => {
    child.kill();
    assert.deepEqual(await exit, [0, null]);
  };
}

test("separate API and worker processes run a queued task and reply through local carbon-serve", async t => {
  const f = await fixture(t);
  await f.stopHost();
  const api = await launch(f.apiConfig);
  try {
    const first = message();
    await f.call(create, first, 202);
    await f.call("/health", null, 503);
    assert.equal((await f.call(usage)).reserved, 0);
    const stop = await launch(f.workerConfig);
    try {
      async function result(body) {
        for (let i = 0; i < 75; i++) {
          const row = await f.call(receipt(body));
          if (row.status) {
            assert.equal(row.state, "succeeded", `Dispatch status ${row.status}`);
            return row;
          }
          await wait(100);
        }
        assert.fail("Timed out waiting for worker");
      }
      const task = await result(first);
      assert.deepEqual(await f.call(create, first), task);
      const followup = message();
      await f.call(`${create}/${task.taskId}/replies`, followup, 202);
      assert.equal((await result(followup)).taskId, task.taskId);
      assert.equal((await f.store.all("SELECT id FROM usage")).length, 1);
      assert.equal((await f.store.all("SELECT machine FROM api_writes WHERE accepted=1")).length, 2);
    } finally { await stop(); }
    await f.call("/health", null, 503);
    assert.equal((await f.stats()).activeMachines, 0);
  } finally { await api(); }
});

test("local carbon-serve skips tunnel registration and exits when its worker pipe closes", async t => {
  const home = await mkdtemp(join(tmpdir(), "guest-"));
  const child = spawn("../desktop/src-tauri/target/debug/carbon-serve", ["--port", "0"], {
    env: { PATH: "/usr/bin:/bin", HOME: home, CARBON_HOME: home, CARBON_NO_ANALYTICS: "1", CARBON_LOCAL_GUEST: "1" },
    stdio: ["pipe", "ignore", "ignore"], timeout: 15000,
  });
  const exit = once(child, "exit");
  t.after(async () => {
    child.kill();
    await exit;
    await rm(home, { recursive: true, force: true });
  });
  for (let i = 0; i < 100; i++) {
    if ((await readdir(home)).includes("serve-port")) break;
    await wait(50);
  }
  assert(Number.parseInt(await readFile(join(home, "serve-port"), "utf8")) > 0);
  child.stdin.end();
  assert.deepEqual(await exit, [0, null]);
  assert(!(await readdir(home)).includes("opentunnel"));
});

test("a protected backup restores queued work and offline deletion clears the workspace but not the replay guard", async t => {
  const f = await fixture(t);
  const body = message();
  const queued = await f.call(create, body, 202);
  await f.stopHost();
  let restored, drop;
  try {
    const copy = { ...f.workerConfig, role: "status" };
    const path = join(f.dir, "backup");
    if (f.store.postgres) {
      const socket = process.env.CARBON_TEST_PG_SOCKET;
      const name = "restore_" + randomUUID().replaceAll("-", "");
      const run = promisify(execFile);
      await run("pg_dump", ["-h", socket, "-Fc", "-f", path, new URL(f.db.databaseUrl).pathname.slice(1)]);
      await f.store.exec("CREATE DATABASE " + name);
      drop = () => f.store.exec("DROP DATABASE " + name);
      await run("pg_restore", ["-h", socket, "--exit-on-error", "--no-owner", "-d", name, path]);
      copy.databaseUrl = "postgres:///" + name + "?host=" + encodeURIComponent(socket);
    } else {
      await backup(f.store.db, path);
      copy.file = path;
    }
    restored = await deployment(copy);
    assert.equal((await restored.stats()).queue.queued, 1);
    const claim = await restored.queue.claim("restore-drill");
    assert.equal(claim.id, queued.id);
    assert.equal(claim.job.prompt, body.prompt);
    assert.equal((await f.stats()).queue.claimed, 0);
  } finally {
    await restored?.close();
    await drop?.();
  }
  const admin = await deployment({ ...f.migration, role: "erase" });
  try {
    await assert.rejects(admin.erase(f.workspace, "Other"), /exact workspace/);
    const worker = await f.startWorker();
    await assert.rejects(admin.erase(f.workspace, "Drill"), /worker/);
    await worker.drain();
    await worker.close();
    await admin.erase(f.workspace, "Drill");
    for (const table of ["dispatch_jobs","dispatch_audit","api_writes","api_keys","machines","usage","split_entitlements","workspaces"]) {
      assert.equal((await f.store.all(`SELECT * FROM ${table}`)).length, 0, table);
    }
    assert.equal((await f.store.all("SELECT * FROM split_billing_receipts")).length, 1);
  } finally { await admin.close(); }
});

test("only the authenticated worker starts the task, with one reservation and one reply after retries", async t => {
  const f = await fixture(t);
  const { call, store } = f;
  const first = message();
  assert.equal((await call("/health", null, 503)).workerOnline, false);
  await call("/create", first, 404, f.session);
  await call("/send", first, 404, f.session);
  const queued = await call(create, first, 202);
  assert.equal(queued.state, "queued");
  assert.equal((await call(create, first, 202)).id, queued.id);
  await call(create, { ...first, prompt: "Changed" }, 409);
  assert.equal((await call(usage)).reserved, 0);
  assert.equal((await store.all("SELECT id FROM machines")).length, 0);
  const raw = JSON.stringify(await store.all("SELECT * FROM dispatch_jobs"));
  for (const text of [first.prompt, f.session, f.token]) assert(!raw.includes(text));
  await f.startHost();
  assert.equal((await call(receipt(first))).state, "queued");
  const worker = await f.startWorker();
  assert.equal((await call("/health")).workerOnline, true);
  await worker.drain();
  const ready = await call(receipt(first));
  assert.equal(ready.state, "succeeded");
  assert.equal(ready.status, 201);
  assert.equal(ready.taskId, f.started[0]);
  assert.deepEqual(await call(create, first), ready);
  const replies = `${create}/${ready.taskId}/replies`;
  const second = message();
  await call(replies, second, 202);
  await worker.drain();
  assert.equal((await call(replies, second)).state, "succeeded");
  assert.equal(f.sent.length, 2);
  assert.equal((await store.all("SELECT * FROM usage")).length, 1);
  assert((await call(usage)).reserved > 0);
  assert.equal((await f.stats()).queue.succeeded, 2);
  assert.equal((await store.all("SELECT id FROM dispatch_jobs WHERE payload IS NOT NULL")).length, 0);
});

test("unverified accounts cannot sign in or continue existing sessions", async t => {
  const f = await fixture(t, { unverified: true });
  await f.signIn(403);
  assert(!f.session);
  await f.call("/api/auth/sign-up/email", f.login, 404);
  await f.setVerified(true);
  await f.signIn();
  await f.mint();
  const body = message();
  await f.call(create, body, 202);
  await f.setVerified(false);
  await f.call("/overview", {}, 403, f.session);
  await f.call(usage, null, 403);
  await (await f.startWorker()).drain();
  assert.equal(f.started.length, 0);
});

test("workspace plan fields alone cannot activate compute and signed billing cannot replay", async t => {
  const f = await fixture(t, { unpaid: true });
  await f.store.run("UPDATE workspaces SET plan='plus',period=?,expires=?", now(), now() + 3000);
  await f.call("/overview", {}, 402, f.session);
  const event = f.polar.signed(f.customer);
  await f.deliver({ ...event, body: event.body + " " }, 400);
  await f.deliver(event);
  await f.deliver(event, 409);
  await f.mint();
  await f.call(create, message(), 202);
  await f.store.run("DELETE FROM split_entitlements");
  await (await f.startWorker()).drain();
  assert.equal(f.started.length, 0);
  await f.call(usage, null, 402);
});

test("a forged workspace, expired grant, revoked key or wrong task cannot reach a worker", async t => {
  const f = await fixture(t);
  const { id: other } = await f.store.create("Other", f.user.id);
  const job = { workspace: other, member: f.user.id, keyId: f.key.id, action: "create", machine: null,
    ...message(), expires: now() + 60 };
  await f.queue.enqueue(job);
  const worker = await f.startWorker();
  await worker.drain();
  assert.equal((await f.queue.lookup(job)).status, 403);
  await f.queue.enqueue({ ...job, ...message(), workspace: f.workspace, action: "reply", machine: randomUUID() });
  await worker.drain();
  await f.call(create, message(), 202);
  await f.call("/apiKeyRevoke", { workspace: f.workspace, id: f.key.id }, 200, f.session);
  await worker.drain();
  await f.mint();
  await f.call(create, message(), 202);
  await f.store.run("UPDATE api_keys SET expires=?", now() - 1);
  await worker.drain();
  assert.equal((await f.stats()).queue.failed, 4);
  assert.equal(f.started.length, 0);
  assert.equal((await f.store.all("SELECT * FROM usage")).length, 0);
});

test("a revoked entitlement interrupts running work and blocks the next queued write", async t => {
  const f = await fixture(t);
  const worker = await f.startWorker();
  await f.call(create, message(), 202);
  await worker.drain();
  await f.call(create, message(), 202);
  f.customer.active_subscriptions = [];
  await f.deliver();
  await worker.drain();
  await worker.maintain();
  assert.equal(f.started.length, 1);
  assert.equal(f.stopped.length, 1);
  assert.equal((await f.stats()).activeMachines, 0);
  assert.equal((await f.stats()).queue.failed, 1);
  await f.deliver(f.delivery, 409);
  await f.call(usage, null, 402);
});

test("revoking a key while the guest starts stops it without sending the first message", async t => {
  const f = await fixture(t);
  f.starting = () => f.call("/apiKeyRevoke", { workspace: f.workspace, id: f.key.id }, 200, f.session);
  await f.call(create, message(), 202);
  await (await f.startWorker()).drain();
  assert.equal(f.sent.length, 0);
  assert.deepEqual(f.stopped, [{ id: f.started[0], remove: true }]);
});

test("capacity is held across task launches and ambiguous replies are never resent", async t => {
  const f = await fixture(t);
  const worker = await f.startWorker();
  for (let n = 0; n < 3; n++) {
    const body = message();
    await f.call(create, body, 202);
    await worker.drain();
    assert.equal((await f.call(receipt(body))).status, n === 2 ? 429 : 201);
  }
  assert.equal(f.started.length, 2);
  assert.equal((await f.store.all("SELECT * FROM usage")).length, 2);
  f.lost = true;
  const path = `${create}/${f.started[0]}/replies`, body = message();
  await f.call(path, body, 202);
  await worker.drain();
  assert.equal((await f.call(path, body)).state, "failed");
  assert.equal(f.sent.length, 3);
});

test("a claim lost before admission is reclaimed, a claim lost after acceptance reuses the receipt", async t => {
  const f = await fixture(t);
  const body = message();
  await f.call(create, body, 202);
  const lost = await f.queue.claim("old-worker");
  await f.store.run(`UPDATE dispatch_jobs SET "leaseUntil"=0`);
  const worker = await f.startWorker();
  await worker.drain();
  const result = await f.call(receipt(body));
  assert.equal(result.state, "succeeded");
  await assert.rejects(f.queue.finish(lost, { status: 500 }), { status: 409 });
  assert.equal(f.started.length, 1);
  const sent = message();
  await f.call(`${create}/${result.taskId}/replies`, sent, 202);
  for (let i = 0; i < 2; i++) {
    await f.queue.claim("interrupted");
    await f.store.run(`UPDATE dispatch_jobs SET "leaseUntil"=0 WHERE state='claimed'`);
  }
  const chat = f.driver.chat;
  f.driver.chat = async (...args) => {
    const reply = await chat(...args);
    await f.store.run(`UPDATE dispatch_jobs SET "leaseUntil"=0 WHERE state='claimed'`);
    return reply;
  };
  await worker.drain();
  await worker.drain();
  const recovered = await f.call(receipt(sent));
  assert.equal(recovered.status, 200);
  assert.equal(recovered.taskId, result.taskId);
  assert.equal(f.sent.length, 2);
});

test("a replacement cleans up a lost Boat allocation by its exact label and fences the previous worker", async t => {
  const f = await fixture(t);
  const calls = [];
  const boat = boatDriver(assert.fail, async (...args) => {
    calls.push(args);
    if (args[0] === "new") {
      await f.store.run("UPDATE split_runtime SET expires=0");
      return JSON.stringify({ event: "ready", id: "bx_unrecorded" });
    }
  }, assert.fail);
  Object.assign(f.driver, { start: boat.start, stop: boat.stop, close: boat.close });
  const worker = await f.startWorker();
  const body = message();
  await f.call(create, body, 202);
  await worker.drain();
  const row = await f.store.one("SELECT * FROM machines");
  assert.equal(row.state, "starting");
  assert.equal(row.provider, null);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "new");
  assert.equal(calls[0][calls[0].indexOf("--visibility") + 1], "private");
  assert.equal(calls[0][calls[0].indexOf("--label") + 1], `carbon_cloud=${row.id}`);
  const replacement = await privateWorker(f.workerConfig, { ...f.driver });
  try {
    await assert.rejects(worker.drain(), /lease lost/);
    assert.deepEqual(calls[1], ["delete", "--label", `carbon_cloud=${row.id}`, "--yes"]);
    assert.equal((await f.store.one("SELECT state FROM machines")).state, "deleted");
    assert.equal((await f.store.one(`SELECT "end" AS until FROM usage`)).until <= now(), true);
    await f.store.run(`UPDATE dispatch_jobs SET "leaseUntil"=0`);
    await replacement.drain();
    assert.equal((await f.call(receipt(body))).state, "failed");
    assert.equal(calls.length, 2);
  } finally { await replacement.close(); }
});

test("a renewed billing period does not change a receipt, another key cannot read it and membership loss blocks it", async t => {
  const f = await fixture(t);
  const body = message();
  const receipt1 = await f.call(create, body, 202);
  const sub = f.customer.active_subscriptions[0];
  sub.current_period_end = new Date(Date.now() + 12 * 3600000).toISOString();
  await f.deliver();
  assert.deepEqual(await f.call(create, body, 202), receipt1);
  await f.mint();
  await f.call(receipt(body), null, 404);
  await f.store.run("DELETE FROM members WHERE workspace=?", f.workspace);
  await (await f.startWorker()).drain();
  assert.equal(f.started.length, 0);
  assert.equal((await f.stats()).queue.failed, 1);
});

test("wrong worker credentials, a second owner, preview and legacy services fail closed", async t => {
  const f = await fixture(t);
  const start = patch => privateWorker({ ...f.workerConfig, ...patch }, f.driver);
  for (const field of ["workerSecret","dispatchSecret","proofSecret","encryptionSecret","deployment"]) {
    await assert.rejects(start({ [field]: field === "deployment" ? "different" : secret() }), /mismatch/);
  }
  await assert.rejects(start({ profile: "production" }), /disabled/);
  await assert.rejects(privateWorker(f.workerConfig, { ...f.driver, simulated: false }), /simulated/);
  await assert.rejects(hostedApi({ ...f.apiConfig, workerSecret: secret() }), /worker credentials/);
  const worker = await f.startWorker();
  await assert.rejects(start({}), /Another worker/);
  const same = await deployment(f.migration);
  await same.close();
  for (const driver of [{ disabled: true }, { simulated: true }, {}]) {
    await assert.rejects(service({ ...f.db, url: f.apiConfig.url, origins: [], polar: {}, authSecret: secret(), driver }), /separate databases/);
  }
  if (f.store.postgres) await assert.rejects(service({ ...f.db, url: f.apiConfig.url, origins: [], polar: {},
    authSecret: secret(), driver: { disabled: true }, stateless: true }), /separate databases/);
  assert.equal((await worker.stats()).workerOnline, true);
});
