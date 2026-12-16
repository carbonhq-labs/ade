import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { request } from "node:https";
import { isAbsolute } from "node:path";
import { test } from "node:test";
import { parseEnv } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { secret } from "./store.mjs";

const example = parseEnv(await readFile(new URL("ops/hosted.env.example", import.meta.url), "utf8"));
const keys = generateKeyPairSync("ed25519");
const shared = { ...example, CARBON_SPLIT_NAME: "ops-drill",
  CARBON_BOAT_PROOF_PUBLIC_KEY: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  CARBON_BOAT_POLAR_ORGANIZATION: randomUUID(), CARBON_BOAT_PLUS_PRODUCT: randomUUID(),
  CARBON_BOAT_PRO_PRODUCT: randomUUID(), CARBON_BOAT_MAX_PRODUCT: randomUUID() };
const dispatch = { CARBON_DISPATCH_SECRET: secret() };
const identity = { CARBON_IDENTITY_SECRET: secret() };
const encryption = { CARBON_ENCRYPTION_SECRET: secret() };
const worker = { ...dispatch, ...encryption, CARBON_WORKER_SECRET: secret() };
const settings = {
  "boat-worker": { ...worker, CARBON_BOAT_PREVIEW_PORT: "4722" },
  "boat-api": { ...dispatch, ...identity, CARBON_BOAT_LISTEN_PORT: "4719", CARBON_BOAT_SENDMAIL: "/usr/sbin/sendmail" },
  "boat-setup": { ...encryption, CARBON_BOAT_LISTEN_PORT: "4721" },
  "boat-billing": { CARBON_BOAT_LISTEN_PORT: "4720", CARBON_BOAT_POLAR_TOKEN: "polar_oat_" + secret(),
    CARBON_BOAT_POLAR_WEBHOOK: secret(), CARBON_BOAT_PROOF_PRIVATE_KEY: keys.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64") },
  migrate: { ...worker, ...identity }, monitor: {}, "boat-check": worker, status: dispatch, "grant-monitor": dispatch,
};

function check(role, patch, status = 0) {
  const user = role.startsWith("boat-") || role === "monitor" ? "carbon_ops_drill_" + role.replace("boat-", "").replace("check", "worker") : "owner";
  const env = { ...shared, CARBON_SPLIT_DATABASE_URL: `postgres://${user}@127.0.0.1:1/ops`, ...settings[role], ...patch };
  const result = spawnSync(process.execPath, ["split.mjs", "preflight", role], { encoding: "utf8", env, timeout: 15000 });
  assert.equal(result.status, status, role);
  for (const value of Object.values(env)) if (value?.length >= 32) assert(!(result.stdout + result.stderr).includes(value));
  if (status) return assert.equal(result.stdout, "");
  const report = JSON.parse(result.stdout);
  assert.equal(report.offline, true);
  assert.equal(report.role, role);
  assert.equal(report.version, 7);
  assert.match(report.pins, /^[a-f0-9]{64}$/);
  return report;
}

test("all hosted v7 roles validate the same public pins offline without approvals, providers or Postgres", () => {
  const reports = Object.keys(settings).map(role => check(role));
  assert.equal(new Set(reports.map(r => r.pins)).size, 1);
  assert.deepEqual(reports.flatMap(r => r.port ?? []).sort(), [4719,4720,4721,4722]);
  assert.notEqual(check("monitor", { CARBON_BOAT_PREVIEW_DOMAIN: "apps.other.test" }).pins, reports[0].pins);
  const app = { CARBON_BOAT_APP_ID: "123", CARBON_BOAT_APP_SLUG: "carbon-drill",
    CARBON_BOAT_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) };
  assert.equal(check("boat-worker", app).publisherConfigured, true);
  check("boat-worker", { ...app, CARBON_BOAT_APP_PRIVATE_KEY: "invalid" }, 1);
  check("boat-api", app, 1);
});

test("offline validation rejects activation, misplaced credentials, mismatched proof keys and unsafe routing", () => {
  check("boat-worker", { CARBON_BOAT_APPROVE: "ops-drill" }, 1);
  check("boat-api", { CARBON_BOAT_HOSTED_APPROVE: "ops-drill" }, 1);
  check("boat-worker", { CARBON_BOAT_PUBLISH_APPROVE: "ops-drill" }, 1);
  check("boat-api", encryption, 1);
  check("monitor", dispatch, 1);
  check("boat-setup", { CARBON_SPLIT_DATABASE_URL: "postgres://carbon_ops_drill_api@127.0.0.1:1/ops" }, 1);
  check("boat-setup", { CARBON_SPLIT_DATABASE_URL: "postgres:///ops?user=carbon_ops_drill_setup&host=/tmp&host=db.example.test" }, 1);
  check("boat-billing", { CARBON_BOAT_PROOF_PRIVATE_KEY: generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "der" }).toString("base64") }, 1);
  check("boat-api", { CARBON_BOAT_PREVIEW_DOMAIN: "apps.example.test" }, 1);
  check("boat-worker", { CARBON_BOAT_PREVIEW_PORT: "0" }, 1);
  check("migrate", { CARBON_SPLIT_URL: "http://cloud.example.test" }, 1);
  check("boat-worker", { PREVIEW_CODE: secret() }, 1);
});

const nginx = process.env.CARBON_TEST_NGINX;
test("the TLS edge separates API, setup, billing and preview traffic on loopback", { skip: !nginx }, async t => {
  assert(isAbsolute(nginx));
  const dir = await mkdtemp("/tmp/carbon-edge-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  const api = "cloud.example.test", preview = "a".repeat(32) + ".apps.preview.test";
  execFileSync("openssl", ["req","-newkey","rsa:2048","-nodes","-x509","-days","1","-subj","/CN=" + api,
    "-addext", `subjectAltName=DNS:${api},DNS:*.apps.preview.test`, "-out","test.crt","-keyout","test.key"],
  { cwd: dir, stdio: "ignore", env: { PATH: process.env.PATH } });
  const ca = await readFile(`${dir}/test.crt`);
  let conf = await readFile(new URL("ops/hosted.nginx.conf", import.meta.url), "utf8");
  const seen = [];
  for (const [i, role] of ["api","billing","setup","preview"].entries()) {
    const service = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      seen.push({ role, path: req.url, headers: req.headers, body });
      res.end(role);
    }).listen(0, "127.0.0.1");
    await once(service, "listening");
    t.after(() => service.close());
    conf = conf.replaceAll(`127.0.0.1:${4719 + i}`, `127.0.0.1:${service.address().port}`);
  }
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  probe.close();
  await once(probe, "close");
  conf = conf.replaceAll("listen 443 ", `listen 127.0.0.1:${port} `).replaceAll(/\/etc\/carbon\/tls\/(api|previews)\./g, `${dir}/test.`);
  assert(!conf.includes("listen 443 "));
  await writeFile(`${dir}/edge.conf`, `pid nginx.pid; error_log stderr; daemon off; master_process off;
    events {} http { client_body_temp_path body; proxy_temp_path proxy; fastcgi_temp_path fcgi;
    uwsgi_temp_path uwsgi; scgi_temp_path scgi; ${conf} }`);
  const args = ["-p", dir, "-c", "edge.conf", "-e", "stderr"];
  execFileSync(nginx, [...args, "-t"], { env: {}, stdio: "pipe" });
  const proxy = spawn(nginx, args, { env: {}, stdio: "ignore" });
  t.after(async () => {
    if (proxy.exitCode === null && !proxy.signalCode) {
      const exit = once(proxy, "exit");
      proxy.kill();
      await exit;
    }
  });
  const send = (path, host = api, body, servername = host) => new Promise((resolve, reject) => {
    const req = request({ hostname: "127.0.0.1", servername, ca, port, agent: false, path,
      method: body ? "POST" : "GET", headers: { host, origin: `https://${host}`, "webhook-signature": "fixture",
        "webhook-id": "delivery", "webhook-timestamp": "123", "content-type": "application/json",
        authorization: "Bearer fixture", cookie: "__Host-carbon=fixture" } }, res => {
      let text = "";
      res.on("data", chunk => { text += chunk; });
      res.on("end", () => resolve(res.statusCode === 200 ? text : res.statusCode));
    });
    req.on("error", reject);
    req.end(body);
  });
  for (let i = 0; ; i++) {
    try { assert.equal(await send("/health"), "api"); break; }
    catch (error) { if (error.code !== "ECONNREFUSED" || i >= 40) throw error; await wait(25); }
  }
  for (const path of ["/return?status=ok","/desktop/read","/api/v1/tasks","/team/revoke","/workflows/submit","/api/auth/sign-out"]) {
    assert.equal(await send(path), "api");
  }
  assert.equal(await send("/provision", api, "{}"), "setup");
  assert.equal(seen.at(-1).headers.authorization, "Bearer fixture");
  assert.equal(seen.at(-1).headers.cookie, undefined);
  assert.equal(seen.at(-1).headers.origin, `https://${api}`);
  assert.equal(seen.at(-1).headers["content-type"], "application/json");
  assert.equal(await send("/handoff/" + "a".repeat(43)), "billing");
  assert.equal(seen.at(-1).headers.cookie, undefined);
  assert.equal(seen.at(-1).headers.authorization, undefined);
  assert.equal(await send("/polar", api, "signed\nbytes"), "billing");
  assert.equal(seen.at(-1).body, "signed\nbytes");
  assert.equal(seen.at(-1).headers.cookie, undefined);
  assert.equal(seen.at(-1).headers.authorization, undefined);
  assert.equal(seen.at(-1).headers["webhook-id"], "delivery");
  assert.equal(seen.at(-1).headers["webhook-timestamp"], "123");
  assert.equal(seen.at(-1).headers["webhook-signature"], "fixture");
  assert.equal(await send("/_carbon/redeem", preview, "ticket"), "preview");
  const { headers } = seen.at(-1);
  assert.equal(headers.host, preview);
  assert.equal(headers.origin, `https://${preview}`);
  assert.equal(headers.cookie, "__Host-carbon=fixture");
  assert.equal(headers.authorization, undefined);
  const count = seen.length;
  assert.equal(await send("/_carbon/open"), 404);
  assert.equal(await send("/provision", api, "{}", preview), 421);
  for (const path of ["//polar","/a/../polar","/%70olar"]) assert.equal(await send(path), 400);
  await assert.rejects(send("/", "unknown.apps.preview.test"));
  assert.equal(seen.length, count);
});
