import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import pg from "pg";
import { apiKeys } from "./apiKeys.mjs";
import { availableFleet } from "./boat.mjs";
import { agents, connections } from "./connections.mjs";
import { dispatchQueue } from "./dispatchQueue.mjs";
import { local } from "./local.mjs";
import { now, sizes } from "./plans.mjs";
import { checkGateway } from "./runtime.mjs";
import { deployment } from "./splitDeployment.mjs";
import { privateBoatWorker, privateWorker } from "./splitWorker.mjs";
import { secret } from "./store.mjs";

const socket = process.env.CARBON_TEST_PG_SOCKET;

async function fixture(t) {
  const name = "boat" + randomUUID().replaceAll("-", "");
  const db = `postgres:///${name}?host=${encodeURIComponent(socket)}`;
  const admin = new pg.Client({ host: socket, database: "postgres" });
  const roles = ["api","billing","worker"].map(role => `carbon_${name}_${role}`);
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const config = { profile: "boat", deployment: name, url: "https://private.example.test", proofKeys: { publicKey },
    polar: { products: [randomUUID(), randomUUID(), randomUUID()] }, role: "worker", manual: true, approveBoat: name,
    databaseUrl: `${db}&user=${roles[2]}`, dispatchSecret: secret(), workerSecret: secret(), encryptionSecret: secret() };
  const owner = { ...config, databaseUrl: db, role: "migrate", identitySecret: secret() };
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  let app;
  const guest = await local();
  const workers = [];
  t.after(async () => {
    for (const worker of workers) await worker.close();
    await guest.close();
    await app?.close();
    await admin.query(`DROP DATABASE ${name}`);
    for (const login of roles) await admin.query(`DROP ROLE IF EXISTS ${login}`);
    await admin.end();
  });
  for (const login of roles) await admin.query(`CREATE ROLE ${login} LOGIN NOINHERIT`);
  app = await deployment(owner);
  const { store } = app;
  const member = randomUUID(), session = randomUUID(), project = randomUUID();
  await store.run(`INSERT INTO "user"(id,name,email,"emailVerified","createdAt","updatedAt")
    VALUES(?,'Operator','worker@example.test',true,now(),now())`, member);
  await store.run(`INSERT INTO session(id,"userId",token,"expiresAt","createdAt","updatedAt")
    VALUES(?,?,?,now()+interval '1 hour',now(),now())`, session, member, secret());
  const { id: workspace } = await store.create("Private", member);
  const period = now() - 172800, expires = now() + 7200;
  await store.run("UPDATE workspaces SET plan='plus',customer='customer',subscription='sub',period=?,expires=? WHERE id=?",
    period, expires, workspace);
  const { binding } = await store.one("SELECT binding FROM split_manifest");
  async function authorize(domain = `carbon/boat-billing/v1:${binding}`, verified = now()) {
    const product = config.polar.products[0];
    const data = JSON.stringify([domain, workspace, "customer", "sub", "plus", product, period, expires, verified]);
    const proof = sign(null, Buffer.from(data), keys.privateKey).toString("hex");
    await store.run(`INSERT INTO split_entitlements VALUES(?,?,?,?)
      ON CONFLICT(workspace) DO UPDATE SET proof=excluded.proof,verified=excluded.verified`, workspace, product, verified, proof);
  }
  await authorize();
  await store.run("INSERT INTO projects VALUES(?,?,?,'','private')", project, workspace, member);
  const models = await connections(store, config.encryptionSecret);
  const key = "sk-ant-api-" + secret();
  const model = await models.save(member, "anthropic", key);
  const { desktop } = apiKeys(store, models, { agents, sizes }, app.verify);
  const context = { project, session, size: "small", consent: { model, github: null, weight: 1, setup: 0, copy: null, branch: "" } };
  const { key: { id: keyId } } = await desktop(workspace, member, context);
  const job = (machine = null) => ({ workspace, member, keyId, requestId: randomUUID(), machine,
    action: machine ? "reply" : "create", desktop: structuredClone(context), prompt: machine ? "Second note" : "First note", expires });

  const calls = [], sends = [], upstream = [], ttls = [];
  let gateway, base, labels, stopped = false;
  const transport = {
    async boat(op, ...args) {
      calls.push(op);
      assert(!args.some(v => [key, config.dispatchSecret, config.workerSecret, config.encryptionSecret].some(s => v.includes(s))));
      if (op === "limits") return JSON.stringify({ machineTypes: [{ type: "small", available: true }] });
      if (op === "new" || op === "extend") ttls.push(Number(args[args.indexOf("--ttl") + 1]));
      if (op === "new") {
        assert.equal(args[args.indexOf("--visibility") + 1], "private");
        assert.equal(args[args.indexOf("--type") + 1], "small");
        assert(Number(args[args.indexOf("--ttl") + 1]) <= 1800);
        labels = Object.fromEntries(args.flatMap((arg, i) => arg === "--label" ? [args[i + 1].split("=")] : []));
        return JSON.stringify({ event: "ready", id: "bx_test" });
      }
      if (op === "list") return JSON.stringify({ pageInfo: { hasMore: false, nextCursor: null, limit: 200 },
        sandboxes: [{ id: "bx_test", access: "owner", labels, state: stopped ? "stopped" : "running" }] });
      if (op === "files") {
        const content = await readFile(args[2], "utf8");
        assert(!content.includes(key));
        if (args[3] === "/home/user/.carbon-gateway") gateway = content;
        return;
      }
      assert.equal(args[0], "bx_test");
      if (op === "info") return JSON.stringify({ sandbox: { state: stopped ? "stopped" : "running",
        archiveAfter: new Date(Date.now() + 1800000).toISOString() } });
      if (op === "extend") return;
      if (op === "stop") { stopped = true; return; }
      assert.equal(op, "exec");
      if (args.includes(checkGateway)) {
        const response = await fetch(base + "/health", { headers: { authorization: `Bearer ${gateway}` } });
        assert.equal(response.status, 200);
        return JSON.stringify({ stdout: "a".repeat(64) + " " + await response.text() });
      }
    },
    openTunnel(vm, remote, port, reverse) {
      assert.equal(vm, "bx_test");
      assert.equal(remote, reverse ? 7412 : 7317);
      if (reverse) base = `http://127.0.0.1:${port}`;
      return { exitCode: null, kill() { this.exitCode = 0; } };
    },
    async forward(url, { headers }) {
      assert.equal(url, "https://api.anthropic.com/v1/messages");
      assert(headers["x-api-key"] === key);
      upstream.push(url);
      return new Response("{}");
    },
    api: {
      async rpc(conn, method) { assert.equal(method, "atom_list"); assert.equal(conn.token, "a".repeat(64)); },
      async initialize(_, m) {
        sends.push(m.prompt);
        return guest.start(m, null, m.deadline, null, async () => {});
      },
      chat(_, m, prompt, ...args) {
        if (prompt) sends.push(prompt);
        return guest.chat(m, prompt, ...args);
      },
      taskSignals: (_, ...args) => guest.taskSignals(...args),
      pulse: (_, m) => guest.pulse(m),
    },
  };
  async function post(token = gateway) {
    const response = await fetch(base + "/v1/messages", { method: "POST", headers: { authorization: `Bearer ${token}` },
      body: JSON.stringify({ model: "claude-sonnet-4" }) });
    return response.status;
  }
  async function start() {
    const worker = await privateBoatWorker(config, transport);
    workers.push(worker);
    return worker;
  }
  return { config, owner, app, job, authorize, calls, sends, upstream, post, start, transport, ttls };
}

test("fleet discovery requires explicit availability for a locally enabled size", async () => {
  const fleet = machineTypes => availableFleet(async () => JSON.stringify({ machineTypes }));
  const malformed = { type: "small", available: "false" };
  const disabled = { type: "xxlarge", available: true };
  await assert.rejects(fleet([malformed]), /No supported/);
  await assert.rejects(fleet([disabled]), /No supported/);
  const mixed = await fleet([malformed, disabled, { type: "large", available: true }]);
  assert.deepEqual(mixed.sizes.filter(s => s.available).map(s => s.id), ["large"]);
});

test("private Boat workers reject rehearsal grants and check configuration before provider access", { skip: !socket }, async t => {
  const { config, owner, app, job, authorize, calls, start, transport } = await fixture(t);
  const home = await mkdtemp(join(tmpdir(), "boat-worker-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const env = { HOME: home, PATH: home, USER: process.env.USER, PGPORT: process.env.PGPORT,
    CARBON_SPLIT_PROFILE: "boat", CARBON_SPLIT_NAME: config.deployment, CARBON_SPLIT_URL: config.url,
    CARBON_SPLIT_DATABASE_URL: config.databaseUrl, CARBON_BOAT_PROOF_PUBLIC_KEY: config.proofKeys.publicKey,
    CARBON_DISPATCH_SECRET: config.dispatchSecret, CARBON_WORKER_SECRET: config.workerSecret, CARBON_ENCRYPTION_SECRET: config.encryptionSecret,
    CARBON_BOAT_PLUS_PRODUCT: config.polar.products[0], CARBON_BOAT_PRO_PRODUCT: config.polar.products[1],
    CARBON_BOAT_MAX_PRODUCT: config.polar.products[2] };
  const cli = (role, patch) => spawnSync(process.execPath, ["split.mjs", role], { env: { ...env, ...patch }, timeout: 10000 }).status;
  assert.equal(cli("boat-check"), 0);
  assert.equal(cli("boat-check", { CARBON_WORKER_SECRET: secret() }), 1);
  assert.equal(cli("boat-check", { CARBON_SPLIT_SANDBOX_TOKEN: "sandbox" }), 1);
  assert.equal(cli("boat-check", { CARBON_IDENTITY_SECRET: secret() }), 1);
  assert.equal(cli("boat-worker"), 1);
  for (const role of ["worker", "api", "billing"]) assert.equal(cli(role), 1);
  assert.equal((await app.store.one("SELECT expires FROM split_runtime")).expires, 0);
  await assert.rejects(privateWorker(config, { simulated: true, requiresModel: true }), /simulated/);
  await assert.rejects(deployment({ ...config, profile: "isolated", url: "http://127.0.0.1:4719" }), /Wrong database profile/);
  await assert.rejects(deployment({ ...owner, role: "billing" }), /admission is disabled/);
  await assert.rejects(deployment({ ...owner, role: "api" }), /admission is disabled/);
  await assert.rejects(deployment({ ...owner, role: "erase" }), /disk cleanup/);
  for (const patch of [{ profile: "isolated" }, { approveBoat: "other" }, { workerSecret: secret() },
    { databaseUrl: owner.databaseUrl }, { polar: { products: ["test-plus","test-pro","test-max"] } },
    { url: "http://127.0.0.1:4719" }, { identitySecret: owner.identitySecret }]) {
    await assert.rejects(privateBoatWorker({ ...config, ...patch }, transport));
  }
  assert.deepEqual(calls, []);
  await writeFile(join(home, "boat"), `#!/bin/sh
    test "$*" = "limits --all --json" || exit 1
    test -z "$CARBON_WORKER_SECRET$CARBON_ENCRYPTION_SECRET$CARBON_DISPATCH_SECRET$CARBON_SPLIT_DATABASE_URL" || exit 1
    echo '{"machineTypes":[{"type":"small","available":true}]}'
  `, { mode: 0o700 });
  const child = spawn(process.execPath, ["split.mjs", "boat-worker"], {
    env: { ...env, CARBON_BOAT_APPROVE: config.deployment }, stdio: ["ignore","pipe","ignore"], timeout: 15000,
  });
  const exit = once(child, "exit");
  try {
    const [ready] = await Promise.race([once(child.stdout, "data"), exit]);
    assert.equal(String(ready), "Private boat-worker ready\n");
    assert((await app.stats()).workerOnline);
  } finally { child.kill(); await exit; }
  assert.equal((await app.store.one("SELECT expires FROM split_runtime")).expires, 0);
  const worker = await start();
  await assert.rejects(start(), /Another worker/);
  for (const domain of ["carbon/split-billing/v1", "carbon/boat-billing/v1:other", undefined]) {
    await authorize(domain, domain ? now() : now() - 86401);
    const body = job();
    await app.queue.enqueue(body);
    await worker.drain();
    assert.equal((await app.queue.lookup(body)).status, 402);
  }
  await authorize();
  const unavailable = job();
  unavailable.desktop.size = "large";
  unavailable.desktop.consent.weight = 4;
  await app.queue.enqueue(unavailable);
  await worker.drain();
  assert.equal((await app.queue.lookup(unavailable)).status, 403);
  await app.store.run('UPDATE "user" SET "emailVerified"=false');
  const unverified = job();
  await app.queue.enqueue(unverified);
  await worker.drain();
  assert.equal((await app.queue.lookup(unverified)).status, 403);
  await app.store.run('UPDATE "user" SET "emailVerified"=true');
  const wrongMember = { ...job(), member: randomUUID() };
  await app.queue.enqueue(wrongMember);
  await worker.drain();
  assert.equal((await app.queue.lookup(wrongMember)).status, 403);
  const replay = job();
  await dispatchQueue(app.store, config.dispatchSecret).enqueue(replay);
  await worker.drain();
  assert.equal((await app.queue.lookup(replay)).state, "failed");
  assert.deepEqual(calls, ["limits"]);
  assert.deepEqual(await app.store.all("SELECT id FROM usage"), []);
});

test("a private Boat worker reattaches to one guest, fences the old gateway and stops on revocation", { skip: !socket }, async t => {
  const { app, job, calls, sends, upstream, post, start } = await fixture(t);
  const worker = await start();
  const body = job();
  await app.queue.enqueue(body);
  await worker.drain();
  const created = await app.queue.lookup(body);
  assert.equal(created.status, 201);
  const machine = () => app.store.one("SELECT * FROM machines WHERE id=?", created.taskId);
  const original = await machine();
  assert.equal(original.provider, "bx_test");
  assert.equal(await post("wrong"), 403);
  assert.equal(await post(), 200);
  await app.store.run("UPDATE split_runtime SET expires=0");
  assert.notEqual(await post(), 200);
  await worker.close();
  const next = await start();
  assert.equal((await machine()).session, original.session);
  assert.equal(await post(), 200);
  assert.deepEqual(await app.queue.enqueue(body), created);
  const reply = job(created.taskId);
  await app.queue.enqueue(reply);
  await next.drain();
  assert.equal((await app.queue.lookup(reply)).status, 202);
  assert.equal(sends.length, 2);
  assert.equal((await app.chats.read(original)).messages.filter(m => m.text.includes(reply.prompt)).length, 1);
  assert.equal(calls.filter(c => c === "new").length, 1);
  assert.equal((await app.store.all("SELECT id FROM usage")).length, 1);
  await app.store.run("DELETE FROM split_entitlements");
  assert.notEqual(await post(), 200);
  assert.equal(upstream.length, 2);
  await next.maintain();
  assert.equal((await machine()).state, "stopped");
  assert.equal(calls.filter(c => c === "stop").length, 1);
  assert((await app.store.one('SELECT "end" AS until FROM usage')).until <= now());
});

test("signed proof bounds allocation, renewal and interrupted extensions", { skip: !socket }, async t => {
  const { app, job, authorize, start, ttls } = await fixture(t);
  const worker = await start();
  const submit = async () => {
    const body = job();
    await app.queue.enqueue(body);
    await worker.drain();
    return app.queue.lookup(body);
  };
  const cutoff = now() + 120;
  await authorize(undefined, now() - 86400 + 20);
  assert.equal((await submit()).status, 402);
  assert.deepEqual(ttls, []);
  await authorize(undefined, cutoff - 86400);
  assert.equal((await submit()).status, 201);
  const deadline = async () => (await app.store.one("SELECT deadline FROM machines")).deadline;
  assert.equal(await deadline(), cutoff);
  assert(ttls[0] > 0 && ttls[0] <= 120);
  await authorize(undefined, cutoff + 300 - 86400);
  await worker.maintain();
  assert.equal(await deadline(), cutoff + 300);
  assert.equal(ttls.length, 2);
  assert(ttls[1] > 0 && ttls[1] <= 420);
  await app.store.run("UPDATE machine_leases SET extending=?", cutoff + 301);
  await app.store.run('UPDATE usage SET "end"=?', cutoff + 301);
  await worker.maintain();
  assert.equal(ttls.length, 2);
  assert.equal((await app.store.one("SELECT state FROM machines")).state, "stopped");
});

for (const damage of ["missing", "short", "duplicate", "oversized"]) {
  test(`replacement refuses to reconnect when the reservation is ${damage}`, { skip: !socket }, async t => {
    const { app, job, calls, start, post } = await fixture(t);
    const worker = await start();
    await app.queue.enqueue(job());
    await worker.drain();
    assert.equal(await post(), 200);
    if (damage === "missing") await app.store.run("DELETE FROM usage");
    if (damage === "short") await app.store.run('UPDATE usage SET "end"="end"-60');
    if (damage === "duplicate") await app.store.run(`INSERT INTO usage(machine,workspace,period,started,"end",weight)
      SELECT machine,workspace,period,started,"end",weight FROM usage`);
    if (damage === "oversized") {
      const until = now() + 3600;
      await app.store.run('UPDATE usage SET "end"=?', until);
      await app.store.run("UPDATE machine_leases SET extending=?", until);
    }
    assert.notEqual(await post(), 200);
    await app.store.run("UPDATE split_runtime SET expires=0");
    await worker.close();
    const prior = calls.length;
    await start();
    assert(!calls.slice(prior).some(op => op === "exec" || op === "extend"));
    assert.equal((await app.store.one("SELECT state FROM machines")).state, "stopped");
  });
}

test("losing ownership during the gateway probe prevents incoming forwarding and guest startup", { skip: !socket }, async t => {
  const { app, job, transport, start, sends } = await fixture(t);
  const { boat, openTunnel } = transport;
  const ports = [];
  transport.boat = async (...args) => {
    const result = await boat(...args);
    if (args.includes(checkGateway)) await app.store.run("UPDATE split_runtime SET expires=0");
    return result;
  };
  transport.openTunnel = (...args) => { ports.push(args[1]); return openTunnel(...args); };
  const worker = await start();
  await app.queue.enqueue(job());
  await worker.drain();
  assert.deepEqual(ports, [7412]);
  assert.deepEqual(sends, []);
});

test("a delayed pulse cannot clear the next worker's pins or update its heartbeat", { skip: !socket }, async t => {
  const { app, job, transport, start } = await fixture(t);
  const worker = await start();
  await app.queue.enqueue(job());
  await worker.drain();
  await app.store.run("UPDATE machine_leases SET heartbeat=0");
  transport.api.pulse = async () => {
    await app.store.run("UPDATE split_runtime SET expires=0");
    return { working: false, waiting: false, queued: [] };
  };
  await assert.rejects(worker.maintain(), /lease lost/);
  assert.equal((await app.store.one("SELECT heartbeat FROM machine_leases")).heartbeat, 0);
  assert.equal((await app.store.all("SELECT machine FROM api_pins")).length, 1);
});
