import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:https";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import pg from "pg";
import { hostedFixture } from "./fixture-hosted.mjs";
import { monitorEvent } from "./monitorAlerts.mjs";
import { now } from "./plans.mjs";
import { grantMonitor, login } from "./splitRoles.mjs";
import { secret } from "./store.mjs";

const failed = { event: "checkFailed", alerts: {} };
const resolved = { event: "resolve", alerts: {} };

test("only known, positive incident counts leave the monitor; no output or inconsistent exits never resolve", () => {
  const report = { at: now(), workerOnline: true, inventoryChecked: true, alerts: {}, private: secret(),
    activeMachines: 3, queue: { queued: 4, claimed: 1, failed: 0, expired: 0 } };
  const event = (status, alerts) => monitorEvent({ status, stdout: JSON.stringify({ ...report, alerts }) });
  const alerts = { overdueDeliveries: 8, proofDeadlineMismatch: 2 };
  assert.deepEqual(event(2, alerts), { event: "incident", alerts });
  assert.deepEqual(event(0, {}), resolved);
  const history = [];
  const queue = { ...report.queue, failed: 500, expired: 27 };
  const stdout = JSON.stringify({ ...report, queue: { ...queue, private: secret() } });
  assert.deepEqual(monitorEvent({ status: 0, stdout }, row => history.push(row)), resolved);
  assert.deepEqual(history, [{ at: report.at, queue }]);
  for (const invalid of [undefined, null, [], {}, { [secret()]: 1 }, { overdueJobs: "prompt" },
    { staleProofs: -1 }, { lostClaims: 1.2 }, { missingInventory: 1 }, { workerOffline: 1 }]) {
    assert.deepEqual(event(2, invalid), failed);
  }
  assert.deepEqual(event(0, alerts), failed);
  assert.deepEqual(event(1, {}), failed);
  assert.deepEqual(monitorEvent({ status: 0, stdout: JSON.stringify({ ...report, queue: null }) }), failed);
  for (const stdout of ["", "{}", "null", "bad", "{}\n{}"]) assert.deepEqual(monitorEvent({ status: 0, stdout }), failed);
  assert.deepEqual(monitorEvent({ status: 0, stdout: JSON.stringify(report), error: new Error("timeout") }), failed);
});

async function receiver(t, onDrill) {
  const dir = await mkdtemp("/tmp/carbon-alert-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-x509", "-days", "1", "-subj", "/CN=localhost",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", "key", "-out", "cert"], { cwd: dir, stdio: "ignore" });
  const token = secret();
  const seen = [];
  const server = createServer({ key: await readFile(`${dir}/key`), cert: await readFile(`${dir}/cert`) }, async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (onDrill) {
      if (req.method !== "POST" || req.url !== "/carbon-monitor-drill" ||
          req.headers.authorization !== `Bearer ${token}`) return res.writeHead(403).end();
      onDrill(JSON.parse(body));
      return res.writeHead(204).end();
    }
    seen.push({ method: req.method, authorized: req.headers.authorization === `Bearer ${token}`, body: JSON.parse(body) });
    if (req.url === "/stall") return;
    if (req.url === "/redirect") return res.writeHead(307, { location: "/receive" }).end();
    if (req.url === "/reject") return res.writeHead(503).end(token);
    res.writeHead(204).end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `https://127.0.0.1:${server.address().port}`;
  async function run(status, env, expected, logQueue = false) {
    const options = { timeout: 22000, env: { NODE_EXTRA_CA_CERTS: `${dir}/cert`, CARBON_MONITOR_ALERT_URL: `${origin}/receive`,
      CARBON_MONITOR_ALERT_TOKEN: token, ...env } };
    const before = seen.length;
    const args = logQueue ? ["monitorAlerts.mjs", "--log-queue"] : ["monitorAlerts.mjs"];
    const { error, stdout, stderr } = await new Promise(resolve =>
      execFile(process.execPath, args, options, (error, stdout, stderr) => resolve({ error, stdout, stderr })));
    assert.equal(error ? error.code : 0, status);
    assert(!(stdout + stderr).includes(token) && !(stdout + stderr).includes(origin));
    if (!expected) {
      assert.equal(stdout, "");
      return assert.match(stderr, /^Monitor alert not delivered\.[^\n]*\n$/);
    }
    assert.equal(stderr, "");
    const lines = stdout.trim().split("\n").map(line => JSON.parse(line));
    if (logQueue) {
      const trend = lines.shift();
      assert(Number.isSafeInteger(trend.at));
      assert.deepEqual(trend, { at: trend.at, queue: { queued: 0, claimed: 0, failed: 0, expired: 0 } });
    }
    assert.deepEqual(lines, [expected]);
    assert.deepEqual(seen.slice(before), [{ method: "POST", authorized: true, body: expected }]);
  }
  return { dir, server, origin, seen, run, token };
}

test("an independent receiver pages on silence, deduplicates incidents and waits for confirmed recovery", async t => {
  const real = process.env.CARBON_TEST_REAL_HEARTBEAT === "1";
  const deadline = 60000;
  if (!real) t.mock.timers.enable({ apis: ["setTimeout"] });
  const missTwoTicks = () => real ? wait(deadline + 50) : t.mock.timers.tick(deadline);
  const pages = [], open = new Set();
  let timer;
  function page(reason) {
    if (!open.has(reason)) pages.push(reason);
    open.add(reason);
  }
  function arm() {
    clearTimeout(timer);
    timer = setTimeout(() => page("missing"), deadline);
  }
  t.after(() => clearTimeout(timer));
  const { origin, token, dir } = await receiver(t, message => {
    arm();
    if (message.event === "incident") {
      assert.deepEqual(message.alerts, { workerOffline: 1 });
      page("fleet");
    } else if (message.event === "checkFailed") {
      assert.deepEqual(message, failed);
      page("check");
    } else {
      assert.deepEqual(message, resolved);
      if (open.size) pages.push("recovered");
      open.clear();
    }
  });
  async function send(action, patch = {}) {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, ["ops/monitor-drill.mjs", action], {
      timeout: 6000, env: { NODE_EXTRA_CA_CERTS: `${dir}/cert`, CARBON_DRILL_ALERT_URL: `${origin}/carbon-monitor-drill`,
        CARBON_DRILL_ALERT_TOKEN: token, CARBON_DRILL_APPROVE: origin, ...patch },
    });
    assert.equal(stderr, "");
    assert.deepEqual(JSON.parse(stdout), { accepted: action, operatorVerified: false });
  }
  arm();
  for (const patch of [{ CARBON_DRILL_APPROVE: undefined }, { CARBON_DRILL_ALERT_TOKEN: secret() },
    { CARBON_DRILL_ALERT_URL: `${origin}/production` }, { CARBON_MONITOR_ALERT_TOKEN: token }]) {
    await assert.rejects(send("healthy", patch), error => error.code === 1 && error.stdout === "" &&
      error.stderr.startsWith("Alert drill failed.") && !error.stderr.includes(token) && !error.stderr.includes(origin));
  }
  assert.deepEqual(pages, []);
  await missTwoTicks();
  assert.deepEqual(pages, ["missing"]);
  await send("healthy");
  await send("incident");
  await send("incident");
  await send("failed");
  assert.deepEqual([...open], ["fleet", "check"]);
  await send("healthy");
  await send("healthy");
  assert.deepEqual(pages, ["missing", "recovered", "fleet", "check", "recovered"]);
  await missTwoTicks();
  assert.equal(pages.at(-1), "missing");
  await send("healthy");
  assert.deepEqual(pages.slice(5), ["missing", "recovered"]);
});

test("the receiver must authenticate over TLS and acknowledge without redirects or delay", async t => {
  const { server, origin, seen, run } = await receiver(t);
  for (const url of [undefined, "invalid", origin.replace("https:", "http:"), origin.replace("//", "///"), origin.replace("//", "//user:pass@"),
    `${origin}?key=private`, `${origin}#private`, `${origin}/carbon-monitor-drill`]) await run(1, { CARBON_MONITOR_ALERT_URL: url });
  await run(1, { CARBON_MONITOR_ALERT_TOKEN: "short" });
  await run(1, { NODE_EXTRA_CA_CERTS: undefined });
  assert.equal(seen.length, 0);
  for (const path of ["redirect", "reject", "stall"]) await run(1, { CARBON_MONITOR_ALERT_URL: `${origin}/${path}` });
  assert.equal(seen.length, 3);
  await new Promise(resolve => server.close(resolve));
  await run(1, {});
});

test("a separate v7 runner posts incidents, recovery and loss of monitoring to a TLS receiver",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
    const { dir, run, server } = await receiver(t);
    const f = await hostedFixture({ delivery: {}, mail() {} });
    const { deployment: name, url, organizationId, proofKeys, previewDomain, polar } = f.apiConfig;
    const observer = login(name, "monitor");
    t.after(async () => {
      await f.close();
      const admin = new pg.Client({ host: process.env.CARBON_TEST_PG_SOCKET, database: "postgres" });
      await admin.connect();
      try { await admin.query(`DROP ROLE IF EXISTS ${observer}`); } finally { await admin.end(); }
    });
    await f.owner.store.run(`CREATE ROLE ${observer} LOGIN NOINHERIT`);
    await grantMonitor(f.owner.store, name);
    const env = {
      PGPORT: process.env.PGPORT, CARBON_SPLIT_PROFILE: "boat", CARBON_BOAT_DELIVERY: "1",
      CARBON_SPLIT_NAME: name, CARBON_SPLIT_URL: url, CARBON_SPLIT_DATABASE_URL: f.db("monitor"),
      CARBON_BOAT_PREVIEW_DOMAIN: previewDomain, CARBON_BOAT_PROOF_PUBLIC_KEY: proofKeys.publicKey,
      CARBON_BOAT_POLAR_ORGANIZATION: organizationId, CARBON_BOAT_PLUS_PRODUCT: polar.products[0],
      CARBON_BOAT_PRO_PRODUCT: polar.products[1], CARBON_BOAT_MAX_PRODUCT: polar.products[2],
      CARBON_SPLIT_INVENTORY: `${dir}/inventory`,
    };
    const inventory = { deployment: name, complete: true, capturedAt: now(), items: [] };
    const snapshot = patch => writeFile(env.CARBON_SPLIT_INVENTORY, JSON.stringify({ ...inventory, ...patch }));
    await snapshot({ items: [{ id: "bx_private", machine: null, state: "running" }] });
    await run(2, env, { event: "incident", alerts: { orphanProvider: 1 } });
    await snapshot({});
    await run(0, env, resolved);
    await run(0, env, resolved, true);
    await snapshot({ capturedAt: now() - 121 });
    await run(1, env, failed);
    await snapshot({});
    await run(1, { ...env, CARBON_DISPATCH_SECRET: secret() }, failed);
    await run(1, { ...env, HOG_PERSONAL_API_KEY: secret() }, failed);
    await run(0, env, resolved);
    await new Promise(resolve => server.close(resolve));
    await run(1, env);
  });
