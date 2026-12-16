import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:https";
import { createServer } from "node:net";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { parseEnv } from "node:util";
import pg from "pg";
import { login } from "./splitRoles.mjs";
import { resendVerification } from "./splitProviders.mjs";
import { secret } from "./store.mjs";

const host = "signin.example.test";
const pair = ["owner@example.test", "guest@example.test"];
const name = "signin" + randomUUID().replaceAll("-", "");
const common = {
  ...parseEnv(execFileSync(process.execPath, ["ops/signin-pins.mjs"], { env: {}, encoding: "utf8" })),
  CARBON_SPLIT_NAME: name, CARBON_SPLIT_URL: "https://" + host, CARBON_SIGNIN_EMAILS: pair.join(","),
  CARBON_DISPATCH_SECRET: secret(), CARBON_IDENTITY_SECRET: secret(),
};
const migration = { ...common, CARBON_WORKER_SECRET: secret(), CARBON_ENCRYPTION_SECRET: secret() };
const api = { ...common, CARBON_BOAT_LISTEN_PORT: "4719", CARBON_BOAT_SENDMAIL: "/usr/sbin/sendmail" };
function run(args, env, expected = 0) {
  const result = spawnSync(process.execPath, ["split.mjs", ...args], { env, encoding: "utf8", timeout: 20000 });
  assert.equal(result.status, expected, args.join(" "));
  if (expected) return assert.equal(result.stdout, "");
  return JSON.parse(result.stdout);
}

test("sign-in staging pins the pair and rejects provider credentials and other roles offline", () => {
  const db = user => `postgres://${user}@127.0.0.1:1/${name}`;
  const settings = { ...api, CARBON_SPLIT_DATABASE_URL: db(login(name, "api")) };
  const args = ["preflight", "boat-api"];
  const owner = run(["preflight", "migrate"], { ...migration, CARBON_SPLIT_DATABASE_URL: db("owner") });
  assert.equal(owner.pins, run(args, settings).pins);
  assert.equal(owner.pins, run(args, { ...settings, CARBON_SIGNIN_EMAILS: pair.toReversed().join(", ") }).pins);
  for (const value of ["", pair[0], `${pair[0]},${pair[0].toUpperCase()}`, `${pair},third@example.test`, "a,b"]) {
    run(args, { ...settings, CARBON_SIGNIN_EMAILS: value }, 1);
  }
  for (const key of ["BOAT_API_KEY", "CARBON_BOAT_APPROVE", "CARBON_BOAT_HOSTED_APPROVE", "CARBON_BOAT_POLAR_TOKEN"]) {
    run(args, { ...settings, [key]: secret() }, 1);
  }
  for (const role of ["boat-worker", "boat-setup", "boat-billing", "boat-check"]) run(["preflight", role], settings, 1);
});

test("only the sign-in API can use a dedicated Resend key instead of sendmail", () => {
  const key = "re_" + secret();
  const args = ["preflight", "boat-api"];
  const env = { ...api, CARBON_SPLIT_DATABASE_URL: `postgres://${login(name, "api")}@127.0.0.1:1/${name}`,
    CARBON_SIGNIN_RESEND_KEY: key };
  run(args, env, 1);
  delete env.CARBON_BOAT_SENDMAIL;
  assert(run(args, env).offline);
  run(args, { ...env, CARBON_SIGNIN_RESEND_KEY: "bad" }, 1);
  run(args, { ...env, RESEND_API_KEY: key }, 1);
  run(["preflight", "migrate"], { ...migration, CARBON_SPLIT_DATABASE_URL: `postgres://owner@127.0.0.1:1/${name}`,
    CARBON_SIGNIN_RESEND_KEY: key }, 1);
});

test("Resend sends one transactional code to an invited address and requires confirmation", async () => {
  const key = "re_" + secret();
  const email = pair[0], code = secret();
  const requests = [];
  const deliver = resendVerification(key, pair, async (url, options) => {
    requests.push(url);
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, `Bearer ${key}`);
    const body = JSON.parse(options.body);
    assert.deepEqual(body.to, [email]);
    assert.equal(body.from, "Carbon <signin@carbonhq.sh>");
    assert(body.text.includes(code) && !body.subject.includes(code));
    return Response.json({ id: randomUUID() });
  });
  await assert.rejects(deliver({ email: "other@example.test", code }), { status: 403 });
  await deliver({ email, code });
  assert.deepEqual(requests, ["https://api.resend.com/emails"]);
  for (const response of [Response.json({}), Response.json({ id: " " }), Response.json({ id: "unexpected" }, { status: 429 })]) {
    await assert.rejects(resendVerification(key, pair, async () => response)({ email, code }), { status: 503 });
  }
});

async function port() {
  const s = createServer().listen(0, "127.0.0.1");
  await once(s, "listening");
  const { port } = s.address();
  s.close();
  await once(s, "close");
  return port;
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode) return;
  const exit = once(child, "exit");
  child.kill();
  await exit;
}

const socket = process.env.CARBON_TEST_PG_SOCKET;
const nginx = process.env.CARBON_TEST_NGINX;
test("two verified users stay isolated across sign-in API restart behind the private TLS edge",
  { skip: !socket || !nginx, timeout: 60000 }, async t => {
    assert(socket.startsWith("/") && nginx.startsWith("/") && !process.env.BOAT_API_KEY);
    const dir = await mkdtemp("/tmp/carbon-signin-");
    const admin = new pg.Client({ host: socket, database: "postgres" });
    await admin.connect();
    const roles = ["api", "billing", "worker", "setup"].map(role => login(name, role));
    const children = [];
    t.after(async () => {
      for (const child of children.reverse()) await stop(child);
      await rm(dir, { recursive: true, force: true });
      try {
        await admin.query(`DROP DATABASE IF EXISTS ${name}`);
        for (const role of roles) await admin.query(`DROP ROLE IF EXISTS ${role}`);
      } finally { await admin.end(); }
    });
    await admin.query(`CREATE DATABASE ${name}`);
    for (const role of roles) await admin.query(`CREATE ROLE ${role} LOGIN NOINHERIT`);
    const db = `postgres:///${name}?host=${encodeURIComponent(socket)}&port=${admin.port}`;
    const owner = { ...migration, CARBON_SPLIT_DATABASE_URL: db + "&user=" + encodeURIComponent(admin.user) };
    assert.equal(run(["migrate"], owner).version, 7);
    const production = { ...owner, CARBON_SPLIT_PROFILE: "boat" };
    delete production.CARBON_SIGNIN_EMAILS;
    run(["migrate"], production, 1);
    const upstream = await port(), edge = await port();
    const mail = dir + "/mail";
    await writeFile(mail, `#!/bin/sh\numask 077\ncat >> ${dir}/inbox\n`, { mode: 0o700 });
    const env = { ...api, CARBON_SPLIT_DATABASE_URL: db + "&user=" + roles[0], CARBON_SIGNIN_APPROVE: name,
      CARBON_BOAT_SENDMAIL: mail, CARBON_BOAT_LISTEN_PORT: String(upstream) };
    run(["boat-api"], { ...env, CARBON_SIGNIN_EMAILS: "owner@example.test,third@example.test" }, 1);
    run(["boat-api"], { ...env, CARBON_SIGNIN_APPROVE: "" }, 1);
    const launch = (bin, args, vars) => {
      const child = spawn(bin, args, { env: vars, stdio: "ignore" });
      children.push(child);
      return child;
    };
    const start = () => launch(process.execPath, ["split.mjs", "boat-api"], env);
    const first = start();
    execFileSync("openssl", ["req", "-newkey", "rsa:2048", "-nodes", "-x509", "-days", "1", "-subj", "/CN=" + host,
      "-addext", `subjectAltName=DNS:${host}`, "-out", "signin.crt", "-keyout", "signin.key"], { cwd: dir, stdio: "ignore" });
    const ca = await readFile(dir + "/signin.crt");
    const conf = (await readFile("ops/signin.nginx.conf", "utf8")).replaceAll("127.0.0.1:8443", `127.0.0.1:${edge}`)
      .replaceAll("127.0.0.1:4719", `127.0.0.1:${upstream}`).replaceAll("/etc/carbon/tls/", dir + "/");
    await writeFile(dir + "/edge.conf", `pid nginx.pid; error_log stderr; daemon off; master_process off;
      events {} http { client_body_temp_path body; proxy_temp_path proxy; fastcgi_temp_path fcgi;
      uwsgi_temp_path uwsgi; scgi_temp_path scgi; ${conf} }`);
    launch(nginx, ["-p", dir, "-c", "edge.conf", "-e", "stderr"], {});
    function send(path, body, token) {
      return new Promise((resolve, reject) => {
        const req = request({ hostname: "127.0.0.1", servername: host, ca, port: edge, path, agent: false,
          method: body ? "POST" : "GET", headers: { host, origin: "tauri://localhost", "content-type": "application/json",
            ...token && { authorization: "Bearer " + token } } }, async res => {
          let text = "";
          for await (const chunk of res) text += chunk;
          resolve({ status: res.statusCode, token: res.headers["set-auth-token"], text });
        });
        req.on("error", reject);
        req.end(JSON.stringify(body));
      });
    }
    async function ready() {
      for (let i = 0; i < 100; i++) {
        const res = await send("/plans").catch(() => null);
        if (res?.status === 200) return;
        await wait(100);
      }
      assert.fail("Sign-in API did not come up behind TLS.");
    }
    await ready();
    assert.equal((await send("/onboarding/start", { email: "third@example.test" })).status, 200);
    await assert.rejects(readFile(dir + "/inbox"), { code: "ENOENT" });
    const accounts = [];
    for (const email of pair) {
      const credentials = { email, password: secret() };
      assert.equal((await send("/onboarding/start", { email })).status, 200);
      const inbox = await readFile(dir + "/inbox", "utf8");
      const code = inbox.split(`To: ${email}\n`)[1]?.match(/\n([\w-]{43})\n/)?.[1];
      assert(code);
      const signup = { ...credentials, code, name: "Tester" };
      if (!accounts.length) {
        assert.equal((await send("/onboarding/finish", { ...signup, email: "third@example.test" })).status, 400);
        assert.equal((await send("/onboarding/finish", { ...signup, email: pair[1] })).status, 400);
      }
      assert.equal((await send("/onboarding/finish", signup)).status, 200);
      assert.equal((await send("/onboarding/finish", signup)).status, 400);
      const { token } = await send("/api/auth/sign-in/email", credentials);
      assert(token);
      const workspace = await send("/onboarding/workspace", { name: "Private" }, token);
      assert.equal(workspace.status, 200);
      accounts.push({ email, token, id: JSON.parse(workspace.text).id });
    }
    assert.notEqual(accounts[0].id, accounts[1].id);
    await stop(first);
    start();
    await ready();
    for (const { email, token, id } of accounts) {
      const response = await send("/overview", {}, token);
      assert.equal(response.status, 200);
      const overview = JSON.parse(response.text);
      assert.equal(overview.user.email, email);
      assert.deepEqual(overview.workspaces.map(w => w.id), [id]);
      assert.deepEqual(overview.hosted, { enrollment: true, checkout: false, setup: false });
      assert(!overview.compute && !overview.privateTasks && !overview.apiAccess && !overview.sizes.some(s => s.available));
      assert(!overview.workflows && !overview.delivery && !overview.publishing && !overview.portPreviews);
      for (const path of ["/checkout", "/portal", "/polar", "/onboarding/setup", "/provision", "/desktop/create",
        "/workflows/submit", "/apiKeyCreate", "/_carbon/redeem", "/api/auth/sign-up/email"]) {
        assert.equal((await send(path, {}, token)).status, 404);
        const direct = await fetch(`http://127.0.0.1:${upstream}${path}`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
        assert.equal(direct.status, 404);
        await direct.body.cancel();
      }
      assert.equal((await send("/api/auth/sign-out", {}, token)).status, 200);
      assert.equal((await send("/overview", {}, token)).status, 401);
    }
  });
