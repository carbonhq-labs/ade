import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer as https } from "node:https";
import { createServer } from "node:net";
import test from "node:test";

const failed = { event: "checkFailed", alerts: {} };
const healthy = { event: "resolve", alerts: {} };
const incident = { event: "incident", alerts: { orphanProvider: 1 } };
const page = { sandboxes: [], pageInfo: { limit: 200, hasMore: false, nextCursor: null } };
const key = () => randomBytes(32).toString("base64url");

async function fixture(t) {
  const dir = await mkdtemp("/tmp/carbon-beta-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(`${dir}/ops`);
  for (const file of ["ops/beta-monitor.mjs", "monitorAlerts.mjs", "plans.mjs", "ops/boat-collector.mjs", "boatInventory.mjs"]) {
    await copyFile(new URL(file, import.meta.url), `${dir}/${file}`);
  }
  await writeFile(`${dir}/boat`, `#!${process.execPath}
const fs = require("node:fs");
const expected = process.platform === "darwin" ? ["PATH", "HOME", "__CF_USER_TEXT_ENCODING"] : ["PATH", "HOME"];
if (process.argv.slice(2).join(" ") !== "list --all --json --no-update" ||
    Object.keys(process.env).some(k => !expected.includes(k))) process.exit(2);
fs.writeSync(1, fs.readFileSync(process.env.HOME + "/page"));
if (fs.existsSync(process.env.HOME + "/fail")) {
  console.error("private provider error");
  process.exit(1);
}
`, { mode: 0o700 });
  await writeFile(`${dir}/split.mjs`, `
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
const path = process.env.CARBON_SPLIT_INVENTORY;
assert.equal(process.argv[2], "monitor");
assert.equal(process.env.CARBON_MONITOR_ALERT_URL, undefined);
assert.equal(process.env.CARBON_MONITOR_ALERT_TOKEN, undefined);
assert.equal(statSync(path).mode & 0o777, 0o600);
const { items, capturedAt } = JSON.parse(readFileSync(path));
if (items.length) assert.deepEqual(items, [{ id: "bx_test", machine: null, state: "running" }]);
console.log(JSON.stringify({ at: capturedAt, workerOnline: true, inventoryChecked: true, activeMachines: 0,
  queue: { queued: 0, claimed: 0, failed: 0, expired: 0 }, alerts: items.length ? { orphanProvider: 1 } : {} }));
process.exitCode = items.length ? 2 : 0;
`);
  const name = "beta-test";
  const pins = { CARBON_SPLIT_NAME: name, CARBON_SPLIT_PROFILE: "boat", CARBON_BOAT_DELIVERY: "1" };
  const stale = JSON.stringify({ deployment: name, complete: true, items: [], capturedAt: Math.floor(Date.now() / 1000) - 30 });
  await writeFile(`${dir}/previous`, stale, { mode: 0o600 });
  await writeFile(`${dir}/page`, JSON.stringify(page));
  const run = (script, args, env) => new Promise(resolve => {
    execFile(process.execPath, [`ops/${script}.mjs`, ...args], { cwd: dir, env, timeout: 10000 },
      (error, stdout, stderr) => resolve({ status: error ? error.code : 0, stdout, stderr }));
  });
  const socket = `${dir}/collector.sock`;
  const collected = [];
  const collector = createServer(async client => {
    const result = await run("boat-collector", [], { PATH: dir, HOME: dir, ...pins });
    collected.push(result);
    client.end(result.stdout);
  }).listen(socket);
  await once(collector, "listening");
  t.after(() => collector.close());

  execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-x509", "-days", "1", "-subj", "/CN=localhost",
    "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", "key", "-out", "cert"], { cwd: dir, stdio: "ignore" });
  const reports = [];
  const token = key(), fallback = key();
  const receiver = https({ key: await readFile(`${dir}/key`), cert: await readFile(`${dir}/cert`) }, async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.method !== "POST" || req.headers.authorization !== `Bearer ${req.url === "/failure" ? fallback : token}`) {
      return res.writeHead(403).end();
    }
    reports.push([req.url, JSON.parse(body)]);
    res.writeHead(req.url === "/reject" ? 503 : 204).end();
  }).listen(0, "127.0.0.1");
  await once(receiver, "listening");
  t.after(() => { receiver.closeAllConnections(); receiver.close(); });
  const origin = `https://127.0.0.1:${receiver.address().port}`;
  const common = { NODE_EXTRA_CA_CERTS: `${dir}/cert`, TMPDIR: dir };
  async function tick(route = "/primary", path = socket) {
    const result = await run("beta-monitor", [path], {
      ...common, ...pins,
      CARBON_SPLIT_INVENTORY: `${dir}/previous`, CARBON_MONITOR_ALERT_URL: origin + route, CARBON_MONITOR_ALERT_TOKEN: token,
    });
    const output = result.stdout + result.stderr;
    for (const value of [token, origin, "private provider", "bx_test"]) assert(!output.includes(value));
    assert.equal(await readFile(`${dir}/previous`, "utf8"), stale);
    assert(!(await readdir(dir)).some(name => name.startsWith("carbon-monitor-")));
    return result;
  }
  const failure = () => run("beta-monitor", ["--failure"], {
    ...common, CARBON_FAILURE_ALERT_URL: `${origin}/failure`, CARBON_FAILURE_ALERT_TOKEN: fallback,
  });
  return { dir, reports, tick, failure, collected, stale };
}

test("a failed collector after success cannot reuse a healthy inventory, even when Boat printed a valid page", async t => {
  const { dir, reports, tick, collected } = await fixture(t);
  assert.equal((await tick()).status, 0);
  await writeFile(`${dir}/fail`, "");
  assert.equal((await tick()).status, 1);
  await rm(`${dir}/fail`);
  await writeFile(`${dir}/page`, JSON.stringify({ ...page, pageInfo: { ...page.pageInfo, hasMore: true } }));
  assert.equal((await tick()).status, 1);
  assert.equal(collected.length, 3);
  for (const result of collected.slice(1)) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "Boat inventory collection failed.\n");
  }
  assert.deepEqual(reports, [["/primary", healthy], ["/primary", failed], ["/primary", failed]]);
});

test("a missing or stalled collector and a replay within the two-minute window all lose monitoring", async t => {
  const { dir, reports, tick, stale } = await fixture(t);
  const path = `${dir}/replay.sock`;
  assert.equal((await tick("/primary", path)).status, 1);
  const replay = createServer(client => client.end(stale)).listen(path);
  await once(replay, "listening");
  t.after(() => replay.close());
  assert.equal((await tick("/primary", path)).status, 1);
  const stalled = createServer(client => client.resume()).listen(`${dir}/stalled.sock`);
  await once(stalled, "listening");
  t.after(() => stalled.close());
  assert.equal((await tick("/primary", `${dir}/stalled.sock`)).status, 1);
  assert.deepEqual(reports, [["/primary", failed], ["/primary", failed], ["/primary", failed]]);
});

test("a rejected incident fails the unit without a stale resolve; its independent failure route only pages", async t => {
  const { dir, reports, tick, failure } = await fixture(t);
  await writeFile(`${dir}/page`, JSON.stringify({ ...page, sandboxes: [{ id: "bx_test", name: "private provider", state: "idle" }] }));
  assert.equal((await tick()).status, 2);
  const rejected = await tick("/reject");
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /not delivered/);
  assert(!rejected.stdout.includes("resolve"));
  assert.equal((await failure()).status, 0);
  assert.deepEqual(reports, [["/primary", incident], ["/reject", incident], ["/failure", failed]]);
  await writeFile(`${dir}/page`, JSON.stringify(page));
  assert.equal((await tick()).status, 0);
  assert.deepEqual(reports.slice(3), [["/primary", healthy]]);
});
