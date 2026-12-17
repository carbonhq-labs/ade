import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { test } from "node:test";
import { parseEnv } from "node:util";
import pg from "pg";
import { edge, sendmail, settings } from "./cloudflare/image/start.mjs";
import { buildContext } from "./cloudflare/configure.mjs";
import { currentLimits } from "./fixture-hosted.mjs";
import { login } from "./splitRoles.mjs";
import { secret } from "./store.mjs";

const base = parseEnv(await readFile(new URL("ops/hosted.env.example", import.meta.url), "utf8"));
const api = { ...base, CARBON_BOAT_LISTEN_PORT: "4719" };
const instance = randomUUID();
const fingerprint = "c".repeat(64);
const mail = "re_" + secret();
const boat = "boat_" + secret();

test("a container accepts only its role, v7 settings and dedicated credential", () => {
  const env = { ROLE: "boat-api", INSTANCE: instance, ROLE_ENV: JSON.stringify(api), MAIL_TOKEN: mail };
  assert.deepEqual(settings("service", env), { ROLE: env.ROLE, ...api });
  for (const patch of [{ ROLE: "migrate" }, { ROLE: "boat-worker" }, { INSTANCE: "" }, { BOAT_CREDENTIAL: boat },
    { MAIL_TOKEN: undefined }, { ROLE_ENV: "[]" }, { ROLE_ENV: "null" }]) {
    assert.throws(() => settings("service", { ...env, ...patch }));
  }
  for (const patch of [{ PATH: "/tmp" }, { CARBON_BOAT_SENDMAIL: "/tmp/mail" }, { CARBON_BOAT_LISTEN_PORT: "8080" },
    { CARBON_BOAT_DELIVERY: 1 }, { CARBON_SPLIT_PROFILE: "signin" }]) {
    assert.throws(() => settings("service", { ...env, ROLE_ENV: JSON.stringify({ ...api, ...patch }) }));
  }
  assert.throws(() => settings("worker", env));
  const worker = { ROLE: "boat-worker", INSTANCE: instance, BOAT_CREDENTIAL: boat,
    ROLE_ENV: JSON.stringify({ ...base, CARBON_BOAT_PREVIEW_PORT: "4722" }) };
  assert.equal(settings("worker", worker).BOAT_CREDENTIAL, undefined);
  assert.throws(() => settings("worker", { ...worker, MAIL_TOKEN: mail }));
  assert.throws(() => settings("worker", { ...worker, BOAT_CREDENTIAL: undefined }));
  const failed = spawnSync(process.execPath, ["cloudflare/image/start.mjs", "service"],
    { env: { ...env, ROLE_ENV: mail }, encoding: "utf8", timeout: 10000 });
  assert.equal(failed.status, 1);
  assert(!(failed.stderr + failed.stdout).includes(mail));
});

test("the private readiness probe is separate from traffic and the role sees only the original host", async t => {
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    res.end(JSON.stringify({ headers: req.headers, distinct: req.headersDistinct, raw: req.rawHeaders, body, url: req.url }));
  });
  edge(server, { ROLE: "boat-api", ...api }, instance, fingerprint);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}`;
  const host = new URL(api.CARBON_SPLIT_URL).host;
  const headers = { "X-Carbon-Host": host };
  const probe = await fetch(url + "/__carbon_ready");
  assert.equal(probe.status, 204);
  assert.equal(probe.headers.get("x-carbon-instance"), instance);
  assert.equal(probe.headers.get("x-carbon-build"), fingerprint);
  const denied = await fetch(url + "/__carbon_ready", { headers });
  assert.equal(denied.status, 404);
  assert(!denied.headers.has("x-carbon-instance"));
  assert.equal((await fetch(url + "/plans")).status, 421);
  assert.equal((await fetch(url + "/plans", { headers: { "x-carbon-host": "other.test" } })).status, 421);
  const result = await (await fetch(url + "/path?q=1", { method: "POST", body: "text", headers })).json();
  assert.equal(result.headers.host, host);
  assert.equal(result.headers["x-carbon-host"], undefined);
  assert.deepEqual(result.distinct.host, [host]);
  assert.equal(result.distinct["x-carbon-host"], undefined);
  assert(!result.raw.some(value => value.toLowerCase() === "x-carbon-host"));
  assert.equal(result.url, "/path?q=1");
  assert.equal(result.body, "text");
});

test("verification mail goes to Resend over HTTPS and needs an accepted message id", async () => {
  const email = "owner@example.test", code = secret();
  await sendmail(mail, async (url, options) => {
    assert.equal(url, "https://api.resend.com/emails");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, `Bearer ${mail}`);
    const body = JSON.parse(options.body);
    assert.equal(body.from, "Carbon <verify@carbonhq.sh>");
    assert.deepEqual(body.to, [email]);
    assert(body.text.includes(code) && !body.subject.includes(code));
    return Response.json({ id: randomUUID() });
  })({ email, code });
  for (const response of [Response.json({ id: " " }), Response.json({ id: "unexpected" }, { status: 429 })]) {
    await assert.rejects(sendmail(mail, async () => response)({ email, code }), /Mail submission failed/);
  }
});

const socket = process.env.CARBON_TEST_PG_SOCKET;
test("four network-isolated Docker containers serve their own role and stop cleanly",
  { skip: !socket || process.env.CARBON_TEST_IMAGES !== "1", timeout: 90000 }, async t => {
    assert(socket.startsWith("/") && !process.env.BOAT_API_KEY);
    const name = "img" + randomUUID().replaceAll("-", "");
    const admin = new pg.Client({ host: socket, database: "postgres" });
    await admin.connect();
    const dir = await mkdtemp("/tmp/carbon-image-");
    const roles = ["api", "billing", "setup", "worker"];
    t.after(async () => {
      await rm(dir, { recursive: true, force: true });
      try {
        await admin.query(`DROP DATABASE IF EXISTS ${name}`);
        for (const role of roles) await admin.query(`DROP ROLE IF EXISTS ${login(name, role)}`);
      } finally { await admin.end(); }
    });
    const { build } = await buildContext(dir);
    await admin.query(`CREATE DATABASE ${name}`);
    for (const role of roles) await admin.query(`CREATE ROLE ${login(name, role)} LOGIN NOINHERIT`);
    const keys = generateKeyPairSync("ed25519");
    const db = `postgres:///${name}?port=${admin.port}`;
    const shared = { ...base, CARBON_SPLIT_NAME: name, CARBON_BOAT_POLAR_ORGANIZATION: randomUUID(),
      CARBON_BOAT_PROOF_PUBLIC_KEY: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
      CARBON_BOAT_PLUS_PRODUCT: randomUUID(), CARBON_BOAT_PRO_PRODUCT: randomUUID(), CARBON_BOAT_MAX_PRODUCT: randomUUID() };
    const dispatch = { CARBON_DISPATCH_SECRET: secret() }, identity = { CARBON_IDENTITY_SECRET: secret() };
    const encryption = { CARBON_ENCRYPTION_SECRET: secret() }, worker = { ...dispatch, ...encryption, CARBON_WORKER_SECRET: secret() };
    execFileSync(process.execPath, ["split.mjs", "migrate"], { env: { ...shared, ...worker, ...identity,
      CARBON_SPLIT_DATABASE_URL: `${db}&host=${encodeURIComponent(socket)}&user=${encodeURIComponent(admin.user)}` } });
    const config = {
      api: { ...identity, ...dispatch },
      billing: { CARBON_BOAT_POLAR_TOKEN: "polar_oat_" + secret(), CARBON_BOAT_POLAR_WEBHOOK: secret(),
        CARBON_BOAT_PROOF_PRIVATE_KEY: keys.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64") },
      setup: encryption, worker,
    };
    await writeFile(`${dir}/boat-cli`, `#!/bin/sh
set -eu
if env | grep -Eq '^(CARBON_|ROLE|INSTANCE|MAIL_TOKEN|BOAT_CREDENTIAL|BOAT_API_KEY)'; then exit 1; fi
case "$*" in
  "login --key-stdin --json") test "$(cat)" = "${boat}"; touch "$HOME/logged-in" ;;
  "limits --all --json") test -f "$HOME/logged-in"; test ! -f "$HOME/credential"
    echo '${JSON.stringify({ currentLimits, machineTypes: [{ type: "small", available: true }] })}' ;;
  *) exit 1 ;;
esac`, { mode: 0o755 });
    for (const [index, role] of roles.entries()) {
      const compute = role === "worker";
      const id = `${name}-${role}`;
      const env = { ROLE: `boat-${role}`, INSTANCE: randomUUID(), BUILD: build,
        ...compute ? { BOAT_CREDENTIAL: boat } : role === "api" ? { MAIL_TOKEN: mail } : {},
        ROLE_ENV: JSON.stringify({ ...shared, ...config[role],
          CARBON_SPLIT_DATABASE_URL: `${db}&host=/pg&user=${login(name, role)}`,
          [compute ? "CARBON_BOAT_PREVIEW_PORT" : "CARBON_BOAT_LISTEN_PORT"]: String(4719 + index),
          [compute ? "CARBON_BOAT_APPROVE" : "CARBON_BOAT_HOSTED_APPROVE"]: name }),
      };
      const child = spawn("docker", ["run", "--pull=never", "--network=none", "--rm", "--name", id,
        "-v", `${socket}:/pg:ro`, ...compute ? ["-v", `${dir}/boat-cli:/usr/local/bin/boat-cli:ro`] : [],
        ...Object.keys(env).flatMap(key => ["-e", key]), compute ? "carbon-test-worker" : "carbon-test-service"],
      { env: { PATH: process.env.PATH, ...env } });
      const exit = once(child, "exit");
      let errors = "";
      child.stderr.on("data", bytes => { errors += bytes; });
      try {
        const [data] = await Promise.race([once(child.stdout, "data"), exit]);
        assert.equal(String(data).trim(), `Private boat-${role} ready`);
        const host = compute ? "a".repeat(32) + "." + shared.CARBON_BOAT_PREVIEW_DOMAIN : new URL(shared.CARBON_SPLIT_URL).host;
        const [path, method, status] = [["/plans", "GET", 200], ["/handoff/" + "a".repeat(43), "GET", 404],
          ["/provision", "OPTIONS", 204], ["/_carbon/open", "GET", 200]][index];
        execFileSync("docker", ["exec", id, "node", "--input-type=module", "-e", `
          import assert from "node:assert/strict";
          const url = "http://127.0.0.1:8080";
          const probe = await fetch(url + "/__carbon_ready");
          assert.equal(probe.status, 204);
          assert.equal(probe.headers.get("x-carbon-instance"), process.env.INSTANCE);
          assert.equal(probe.headers.get("x-carbon-build"), process.env.BUILD);
          const response = await fetch(url + "${path}", { method: "${method}", headers: { "x-carbon-host": "${host}" } });
          assert.equal(response.status, ${status});
          if ("${role}" === "api") assert.equal((await response.json()).automationEvents, false);
        `]);
        execFileSync("docker", ["stop", "-t", "10", id]);
        assert.deepEqual(await exit, [0, null]);
        assert(!errors.includes(boat) && !errors.includes(mail));
      } finally {
        if (child.exitCode === null) spawnSync("docker", ["rm", "-f", id]);
      }
    }
  });
