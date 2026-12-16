import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { desktopFixture } from "./fixture-desktop.mjs";
import { dispatchQueue } from "./dispatchQueue.mjs";
import { deployment } from "./splitDeployment.mjs";
import { privateWorker } from "./splitWorker.mjs";
import { now } from "./plans.mjs";

const socket = process.env.CARBON_TEST_PG_SOCKET;

async function fixture(t) {
  const f = await desktopFixture({});
  const { deployment: name, dispatchSecret, proofKeys, url, polar } = f.workerConfig;
  const login = `carbon_${name}_monitor`;
  const owner = new pg.Client({ host: socket, database: name });
  await owner.connect();
  let monitor;
  t.after(async () => {
    await monitor?.close();
    await owner.end();
    await f.close();
    const admin = new pg.Client({ host: socket, database: "postgres" });
    await admin.connect();
    try { await admin.query(`DROP ROLE IF EXISTS ${login}`); }
    finally { await admin.end(); }
  });
  await owner.query(`CREATE ROLE ${login} LOGIN NOINHERIT`);
  const db = `postgres:///${name}?host=${encodeURIComponent(socket)}`;
  const config = { deployment: name, profile: "isolated", role: "monitor", databaseUrl: `${db}&user=${login}`, proofKeys, url, polar };
  function cli(role, expected, extra) {
    const result = spawnSync(process.execPath, ["split.mjs", role], { timeout: 15000, encoding: "utf8", env: {
      PATH: process.env.PATH, USER: process.env.USER, PGPORT: process.env.PGPORT,
      CARBON_SPLIT_PROFILE: config.profile, CARBON_SPLIT_NAME: name, CARBON_SPLIT_URL: url,
      CARBON_PROOF_PUBLIC_KEY: proofKeys.publicKey, CARBON_SPLIT_DATABASE_URL: config.databaseUrl, ...extra,
    } });
    assert.equal(result.status, expected, result.stderr);
    return result.stdout && JSON.parse(result.stdout);
  }
  cli("grant-monitor", 0, { CARBON_SPLIT_DATABASE_URL: db, CARBON_DISPATCH_SECRET: dispatchSecret });
  monitor = await deployment(config);
  return { ...f, config, login, cli, report: monitor.report };
}

test("the isolated monitor cannot read content or reconcile work; the replacement owns cleanup", { skip: !socket }, async t => {
  const f = await fixture(t);
  const { store, report, cli, config, workerConfig } = f;
  const restricted = new pg.Client({ connectionString: config.databaseUrl });
  await restricted.connect();
  try {
    for (const sql of ["SELECT payload FROM dispatch_jobs", "SELECT name FROM machines", "SELECT content FROM pending_prompts",
      "SELECT token FROM session", "SELECT dispatch FROM split_manifest", "UPDATE split_runtime SET expires=0", "DELETE FROM usage"]) {
      await assert.rejects(restricted.query(sql), { code: "42501" });
    }
  } finally { await restricted.end(); }
  assert.deepEqual(cli("monitor", 2).alerts, { workerOffline: 1 });
  cli("monitor", 1, { CARBON_DISPATCH_SECRET: workerConfig.dispatchSecret });
  await assert.rejects(deployment({ ...config, databaseUrl: workerConfig.databaseUrl }), /role mismatch/);
  const other = config.url.endsWith(":4719") ? 4720 : 4719;
  await assert.rejects(deployment({ ...config, url: `http://127.0.0.1:${other}` }), /configuration mismatch/);
  const at = now(), workspace = randomUUID(), id = randomUUID();
  await store.run("INSERT INTO workspaces(id,name,period,expires,plan) VALUES(?,'Private',1,?,'plus')", workspace, at + 3600);
  const queue = dispatchQueue(store, workerConfig.dispatchSecret, () => at - 360);
  const request = { workspace, member: randomUUID(), keyId: randomUUID(), requestId: randomUUID(), action: "create",
    machine: null, prompt: "Private test prompt", expires: at + 900 };
  await queue.enqueue(request);
  await queue.claim("previous");
  await store.run(`INSERT INTO machines(id,workspace,name,audience,kind,size,weight,state,created,deadline)
    VALUES(?,?,'Private','private','task','small',1,'starting',?,?)`, id, workspace, at - 360, at + 900);
  await store.run("INSERT INTO machine_leases(machine,period,heartbeat,activity) VALUES(?,1,?,?)", id, at - 360, at - 360);
  await store.run(`INSERT INTO usage(machine,workspace,period,started,"end",weight) VALUES(?,?,1,?,?,1)`, id, workspace, at - 360, at + 900);
  const before = await store.one("SELECT * FROM dispatch_jobs");
  const alarm = cli("monitor", 2);
  assert.deepEqual(alarm.alerts, { workerOffline: 1, unownedMachines: 1, lostClaims: 1, overdueJobs: 1, stalledTransitions: 1 });
  assert(alarm.queue.oldestSeconds >= 360);
  for (const value of [workspace, id, request.prompt, before.payload]) assert(!JSON.stringify(alarm).includes(value));
  assert.deepEqual(await store.one("SELECT * FROM dispatch_jobs"), before);
  const stops = [];
  const worker = await privateWorker({ ...workerConfig, manual: true }, {
    simulated: true, requiresModel: true, start: assert.fail, chat: assert.fail,
    async stop(m, remove) { stops.push([m.id, remove]); },
  });
  try {
    await worker.drain();
    assert.deepEqual(stops, [[id, true]]);
    assert.equal((await store.one("SELECT state FROM machines")).state, "deleted");
    const usage = await store.all('SELECT "end" AS until FROM usage');
    assert.equal(usage.length, 1);
    assert(usage[0].until <= now());
    assert.deepEqual(cli("monitor", 0).alerts, {});
    assert.equal((await report()).queue.failed, 1);
  } finally { await worker.close(); }
  await store.run(`GRANT SELECT (payload) ON dispatch_jobs TO ${f.login}`);
  await assert.rejects(deployment(config), /Unexpected database privileges/);
});

test("monitor compares reservations and isolated inventory without touching provider resources", { skip: !socket }, async t => {
  const { report, store, config } = await fixture(t);
  const at = now(), id = randomUUID(), workspace = randomUUID();
  await store.run("UPDATE split_runtime SET heartbeat=?,expires=? WHERE id=1", at, at + 45);
  await store.run("INSERT INTO workspaces(id,name,period,expires,plan) VALUES(?,'Private',1,?,'plus')", workspace, at + 7200);
  await store.run(`INSERT INTO machines(id,workspace,name,audience,kind,size,weight,state,created,deadline,provider)
    VALUES(?,?,'Private','private','task','default',2,'running',?,?,'bx_one')`, id, workspace, at - 360, at + 900);
  await store.run("INSERT INTO machine_leases(machine,period,heartbeat,activity,extending) VALUES(?,1,?,?,?)", id, at, at, at + 1800);
  const span = (start, end, weight) => store.run(`INSERT INTO usage(machine,workspace,period,started,"end",weight)
    VALUES(?,?,1,?,?,?)`, id, workspace, start, end, weight);
  await span(at - 500, at - 360, 2);
  await span(at - 360, at + 1800, 2);
  const item = { machine: id, id: "bx_one", state: "running" };
  const inventory = { deployment: config.deployment, complete: true, capturedAt: at, items: [item] };
  assert.equal((await report()).inventoryChecked, false);
  assert.deepEqual((await report()).alerts, { missingInventory: 1 });
  assert.deepEqual((await report(inventory)).alerts, {});
  for (const invalid of [null, { complete: false }, { deployment: "other" }, { capturedAt: at - 121 }, { items: [item, item] }]) {
    await assert.rejects(report(invalid && { ...inventory, ...invalid }), /inventory/);
  }
  assert.deepEqual((await report({ ...inventory, items: [] })).alerts, { missingProvider: 1 });
  const extra = { ...item, id: "bx_two", machine: randomUUID() };
  assert.deepEqual((await report({ ...inventory, items: [item, extra] })).alerts, { orphanProvider: 1 });
  assert.deepEqual((await report({ ...inventory, items: [item, { ...extra, machine: id }] })).alerts, { providerMismatch: 1 });
  await store.run("UPDATE machine_leases SET heartbeat=?", at - 90);
  await span(at - 1, at + 900, 1);
  assert.deepEqual((await report(inventory)).alerts, { reservationMismatch: 1, staleMachines: 1, overlappingUsage: 1, invalidUsage: 1 });
  await store.run("UPDATE machines SET state='stopped',deadline=NULL");
  assert.deepEqual((await report(inventory)).alerts, { reservedAfterStop: 1, overlappingUsage: 1, invalidUsage: 1, providerState: 1 });
  await span(at - 1000000, at - 500, 2);
  assert.equal((await report()).alerts.overBudget, 1);
  await store.run("INSERT INTO split_entitlements VALUES(?,'plus',?,'private')", workspace, at - 44000);
  await store.run("INSERT INTO split_billing_retries VALUES(?,'private',1,?,'private')", workspace, at - 120);
  await store.run("INSERT INTO pending_prompts VALUES(?,?,NULL,'uncertain','private',?,'private')", randomUUID(), id, at - 300);
  const { alerts } = await report(inventory);
  assert.equal(alerts.billingRetries, 1);
  assert.equal(alerts.staleProofs, 1);
  assert.equal(alerts.uncertainPrompts, 1);
});
