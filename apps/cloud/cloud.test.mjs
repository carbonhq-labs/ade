import { test } from "node:test";
import { tmpdir } from "node:os";
import { mkdtemp, rm } from "node:fs/promises";
import { join as joinPath } from "node:path";
import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { fixturePolar } from "./fixture-polar.mjs";
import { service } from "./service.mjs";
import { local } from "./local.mjs";
import { now, secret, hash } from "./store.mjs";
import { plans } from "./plans.mjs";
import { spawnSync } from "node:child_process";
import { runtime } from "./runtime.mjs";
import { agents, connections } from "./connections.mjs";
import { proxy, verifyProvider } from "./proxy.mjs";

import pg from "pg";
import { randomUUID } from "node:crypto";

async function isolatedDatabase() {
  const host = process.env.CARBON_TEST_PG_SOCKET;
  if (!host) return;
  assert(host.startsWith("/"), "Tests require a local Postgres socket");
  const admin = new pg.Client({ host, database: "postgres" });
  await admin.connect();
  const name = "carbon_test_" + randomUUID().replaceAll("-", "");
  await admin.query("CREATE DATABASE " + name);
  return {
    url: "postgres:///" + name + "?host=" + encodeURIComponent(host),
    async drop() {
      await admin.query("DROP DATABASE " + name + " WITH (FORCE)");
      await admin.end();
    },
  };
}

async function setup(t, driver = {}, file = ":memory:") {
  const database = await isolatedDatabase();
  const polar = fixturePolar("");
  const config = {
    url: "http://127.0.0.1:4719", origins: ["tauri://localhost"], file, databaseUrl: database?.url, authSecret: secret(),
    polar, driver, social: { github: { clientId: "test", clientSecret: secret() }, google: { clientId: "test", clientSecret: secret() } },
  };
  let app, url;
  async function restart() {
    await app?.close();
    app = await service(config);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    url = "http://127.0.0.1:" + app.server.address().port;
  }
  t.after(async () => { await app?.close(); await database?.drop(); });
  await restart();
  const post = (path, data, token) => fetch(url + "/" + path, { method: "POST",
    headers: { "content-type": "application/json", origin: "tauri://localhost", authorization: "Bearer " + token },
    body: JSON.stringify(data) });
  async function account(name) {
    const password = secret();
    const email = name + "@example.test";
    const signup = await post("api/auth/sign-up/email", { name, email, password });
    assert.equal(signup.status, 200);
    const token = signup.headers.get("set-auth-token");
    assert(token);
    const { user } = await signup.json();
    return { ...user, token, password, email, async call(path, data = {}, status = 200) {
      const result = await post(path, data, token);
      const body = await result.json();
      assert.equal(result.status, status, path + " " + JSON.stringify(body));
      return body;
    } };
  }
  const owner = await account("owner");
  const { id: workspace } = await owner.call("workspace", { name: "Team" });
  async function pay(plan = "plus") {
    const checkout = await owner.call("checkout", { workspace, plan });
    const result = await fetch(url + checkout.url, { method: "POST" });
    assert.equal(result.status, 200, await result.text());
  }
  async function join(member) {
    const { code } = await owner.call("invite", { workspace });
    await member.call("join", { code });
    return code;
  }
  return { ...app, workspace, owner, account, post, url, polar, pay, join, restart };
}
test("Better Auth sign-in, sign-out and OAuth handoff bind the browser code to the requesting device", async t => {
  const { owner, post, url } = await setup(t);
  assert.equal((await post("overview", {}, "bad")).status, 401);
  const verifier = secret();
  for (const id of ["github", "google"]) {
    const result = await fetch(url + "/login/" + id + "/" + hash(verifier), { redirect: "manual" });
    assert.equal(result.status, 302);
    const link = new URL(result.headers.get("location"));
    assert.equal(link.hostname, id === "github" ? "github.com" : "accounts.google.com");
    assert(link.searchParams.get("redirect_uri").endsWith("/callback/" + id));
  }
  const login = await post("api/auth/sign-in/email", { email: owner.email, password: owner.password });
  const result = await fetch(url + "/login/complete/" + hash(verifier), {
    headers: { cookie: login.headers.get("set-cookie").split(";")[0] },
  });
  const code = (await result.text()).match(/<h2>(.+)<\/h2>/)?.[1];
  assert(code);
  const exchange = "login/exchange/" + code;
  assert.equal((await post(exchange, {}, secret())).status, 401);
  const { token, newAccount } = await (await post(exchange, {}, verifier)).json();
  assert.equal(newAccount, false);
  assert.equal((await post("overview", {}, token)).status, 200);
  assert.equal((await post(exchange, {}, verifier)).status, 401);
  const registration = await fetch(url + "/login/complete/" + hash(verifier) + "/new", {
    headers: { cookie: login.headers.get("set-cookie").split(";")[0] },
  });
  const signupCode = (await registration.text()).match(/<h2>(.+)<\/h2>/)?.[1];
  assert(signupCode);
  const signup = await (await post("login/exchange/" + signupCode, {}, verifier)).json();
  assert.equal(signup.newAccount, true);
  assert.equal(signup.token, token);
  await owner.call("api/auth/sign-out");
  await owner.call("overview", {}, 401);
});
for (const plan of plans) test(plan.name + " requires a verified current subscription and rejects replay after cancellation", async t => {
  const { owner, workspace, url, polar, pay } = await setup(t);
  await owner.call("create", { workspace }, 402);
  await owner.call("invite", { workspace }, 402);
  await owner.call("checkout", { workspace, plan: "free" }, 400);
  const first = await owner.call("checkout", { workspace, plan: plan.id });
  assert.equal((await owner.call("checkout", { workspace, plan: plan.id })).url, first.url);
  await owner.call("project", { workspace, repo: "org/test" }, 402);
  await pay(plan.id);
  const current = async () => (await owner.call("overview")).workspaces[0];
  assert.equal((await current()).plan, plan.id);
  await owner.call("checkout", { workspace, plan: plan.id }, 409);
  const event = polar.signed(polar.customers.get(workspace));
  const webhook = body => fetch(url + "/polar", { method: "POST", headers: event.headers, body });
  assert.equal((await webhook(event.body + " ")).status, 400);
  assert.equal((await webhook(event.body)).status, 200);
  const portal = await owner.call("portal", { workspace });
  assert.equal((await fetch(url + portal.url, { method: "POST" })).status, 200);
  assert.equal((await webhook(event.body)).status, 200);
  assert.equal((await current()).plan, null);
  await owner.call("invite", { workspace }, 402);
});
test("sharing requires both project and Atom access, including for direct messages and resume", async t => {
  const { owner, workspace, pay, account, join } = await setup(t, await local());
  await pay();
  await owner.call("connect", { provider: "anthropic" });
  const a = await account("teammate");
  const b = await account("other");
  const code = await join(a);
  await b.call("join", { code }, 404);
  await join(b);
  await a.call("portal", { workspace }, 403);
  const { id: project } = await owner.call("project", { workspace, repo: "octocat/Hello-World" });
  const { id } = await owner.call("create", { workspace, project, name: "Atlas", kind: "atom", size: "small" });
  const list = async who => (await who.call("overview")).workspaces[0].machines;
  const share = (id, audience, users = []) => owner.call("share", { workspace, id, audience, users });
  await share(id, "workspace");
  assert.deepEqual(await list(a), []);
  await a.call("read", { workspace, id }, 403);
  await share(project, "specific", [a.id]);
  assert.equal((await list(a)).length, 1);
  assert.deepEqual(await list(b), []);
  await share(project, "workspace");
  await share(id, "specific", [a.id]);
  await a.call("share", { workspace, id, audience: "workspace", users: [] }, 403);
  await b.call("send", { workspace, id, prompt: "hi" }, 403);
  await a.call("send", { workspace, id, prompt: "Check the build" });
  let messages = [];
  for (let attempt = 0; attempt < 100; attempt++) {
    messages = (await owner.call("read", { workspace, id })).messages;
    if (messages.some(m => m.role === "assistant")) break;
    await wait(50);
  }
  assert(messages.some(m => m.text === "[teammate] Check the build"));
  assert(messages.some(m => m.role === "assistant"));
  await a.call("stop", { workspace, id });
  await b.call("resume", { workspace, id }, 403);
  await a.call("resume", { workspace, id });
  assert((await a.call("read", { workspace, id })).messages.some(m => m.text.includes("Check the build")));
  await share(project, "private");
  await a.call("read", { workspace, id }, 403);
  await share(project, "workspace");
  await owner.call("remove", { workspace, member: a.id });
  await a.call("read", { workspace, id }, 403);
  await join(a);
  assert.deepEqual(await list(a), []);
  await owner.call("delete", { workspace, id });
  assert.deepEqual(await list(owner), []);
});
test("reserve the last weighted minutes exactly once, release on stop and reset on renewal", async t => {
  const driver = { async start(m, repo, deadline, key, save) { await save("vm"); await wait(20); return "session"; }, async stop() {} };
  const { owner, workspace, pay, store, polar, url } = await setup(t, driver);
  await pay();
  const input = { workspace, size: "large", kind: "task", name: "Run tests" };
  const { id } = await owner.call("create", input);
  assert.equal((await owner.call("overview")).workspaces[0].reserved, 7200);
  await owner.call("stop", { workspace, id });
  await store.run(`UPDATE usage SET started=?,"end"=? WHERE machine=?`, now() - 149930, now(), id);
  const results = await Promise.all([0, 1].map(() => fetch(url + "/resume", {
    method: "POST", headers: { authorization: "Bearer " + owner.token, "content-type": "application/json" },
    body: JSON.stringify({ workspace, id }),
  })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  await owner.call("create", input, 402);
  const sub = polar.customers.get(workspace).active_subscriptions[0];
  sub.current_period_start = new Date(Date.now() - 86400000).toISOString();
  const event = polar.signed(polar.customers.get(workspace));
  await fetch(url + "/polar", { method: "POST", ...event });
  assert.equal((await owner.call("overview")).workspaces[0].used, 0);
});
test("model proxy only forwards authenticated model requests, without passing client credentials upstream", async t => {
  const key = secret();
  const relay = await proxy(() => key, now() + 60, async (url, opts) => {
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    assert.equal(opts.headers["x-api-key"], key);
    assert.equal(opts.headers.authorization, undefined);
    assert.equal(opts.redirect, "error");
    return new Response("ok");
  });
  t.after(() => relay.close());
  const post = (path, credential) => fetch("http://127.0.0.1:" + relay.port + path, {
    method: "POST", headers: { authorization: "Bearer " + credential }, body: JSON.stringify({ model: "claude-opus-5-5" }),
  });
  assert.equal((await post("/v1/messages", "bad")).status, 403);
  assert.equal((await post("/v1/other", relay.token)).status, 403);
  assert.equal(await (await post("/v1/messages", relay.token)).text(), "ok");
});
test("switch plans in one checkout and recover a missed webhook from Polar", async t => {
  const { owner, workspace, polar, account, join } = await setup(t);
  const first = await owner.call("checkout", { workspace, plan: "plus" });
  const second = await owner.call("checkout", { workspace, plan: "max" });
  assert.equal(first.url, second.url);
  const checkout = await polar.api.checkouts.get(first.url.split("/").at(-1));
  assert.equal(checkout.amount, 10000);
  await owner.call("sync", { workspace });
  const current = async () => (await owner.call("overview")).workspaces[0];
  assert.equal((await current()).plan, null);
  checkout.status = "succeeded";
  const subscription = {
    id: "subscription", product_id: checkout.product_id, amount: 10000, status: "active",
    currency: "usd", recurring_interval: "month", current_period_start: new Date().toISOString(),
    current_period_end: new Date(Date.now() + 100000).toISOString(),
  };
  const customer = { external_id: workspace, id: "unrelated", active_subscriptions: [subscription] };
  polar.customers.set(workspace, customer);
  await owner.call("sync", { workspace }, 409);
  customer.id = checkout.customer_id;
  subscription.amount = 0;
  await owner.call("sync", { workspace });
  assert.equal((await current()).plan, null);
  subscription.amount = 10000;
  await owner.call("sync", { workspace });
  assert.equal((await current()).plan, "max");
  const guest = await account("guest");
  await join(guest);
  await guest.call("sync", { workspace }, 403);
  customer.active_subscriptions = [];
  await owner.call("sync", { workspace });
  assert.equal((await current()).plan, null);
});

test("removal and cancellation stop machines and revoke the creator's connection", async t => {
  const keys = new Set();
  const running = new Set();
  const driver = {
    async start(m, repo, deadline, key, save) {
      await save("vm");
      keys.add(m.id);
      running.add(m.id);
      return "session";
    },
    async stop(m) { running.delete(m.id); },
    forget(id) { keys.delete(id); },
  };
  const { owner, workspace, pay, account, join, url } = await setup(t, driver);
  await pay();
  const member = await account("member");
  await join(member);
  const input = { workspace, size: "small", name: "Haze", kind: "atom" };
  const { id } = await member.call("create", input);
  await member.call("share", { workspace, id, audience: "workspace", users: [] });
  assert.equal((await owner.call("overview")).workspaces[0].machines[0].id, id);
  await owner.call("remove", { workspace, member: member.id });
  assert.equal(running.size, 0);
  assert.equal(keys.size, 0);
  await owner.call("resume", { workspace, id }, 403);
  assert.deepEqual((await owner.call("overview")).workspaces[0].machines, []);
  await join(member);
  assert.equal((await member.call("overview")).workspaces[0].machines[0].state, "stopped");
  await owner.call("resume", { workspace, id }, 403);
  await owner.call("create", input);
  const portal = await owner.call("portal", { workspace });
  await fetch(url + portal.url, { method: "POST" });
  assert.equal(keys.size, 0);
  assert.equal(running.size, 0);
});

test("keep the reservation until failed provisioning is cleaned up", async t => {
  let tries = 0;
  const driver = {
    async start(m, repo, deadline, key, save) { await save("failed-vm"); throw new Error("setup failed"); },
    async stop(m, remove) {
      assert.equal(m.provider, "failed-vm");
      assert(remove);
      if (++tries === 1) throw new Error("delete failed");
    },
  };
  const { owner, workspace, pay, fleet } = await setup(t, driver);
  await pay();
  await owner.call("create", { workspace, size: "small", name: "Test", kind: "atom" }, 502);
  const current = async () => (await owner.call("overview")).workspaces[0];
  assert.equal((await current()).reserved, 1800);
  await fleet.sweep();
  assert.equal(tries, 2);
  assert.deepEqual((await current()).machines, []);
  assert.equal((await current()).reserved, (await current()).used);
});

test("a private cloud task only becomes visible after sharing and stays in its workspace", async t => {
  const { owner, workspace, pay, join, account } = await setup(t, await local());
  await pay("pro");
  await owner.call("connect", { provider: "anthropic" });
  const guest = await account("guest");
  await join(guest);
  const name = "Check this change. ".repeat(20).trim();
  const { id } = await owner.call("create", { workspace, kind: "task", name, size: "default" });
  await guest.call("read", { workspace, id }, 403);
  await owner.call("share", { workspace, id, audience: "specific", users: [guest.id] });
  assert((await guest.call("read", { workspace, id })).messages.some(m => m.text === name));
  await guest.call("share", { workspace, id, audience: "workspace", users: [] }, 403);
  await owner.call("read", { workspace, id, task: "unknown" }, 403);
  const { messages } = await owner.call("read", { workspace, id });
  assert(messages.some(m => m.text === name));
  const other = await owner.call("workspace", { name: "Other" });
  await guest.call("read", { workspace: other.id, id }, 403);
  await owner.call("delete", { workspace, id });
});

test("lease expiry and service shutdown stop compute without deleting the machine", async t => {
  const stopped = [];
  const driver = {
    async start(m, repo, deadline, key, save) { await save("vm"); return "session"; },
    async stop(m, remove) { stopped.push([m.id, remove]); },
  };
  const { owner, workspace, pay, store, fleet, close } = await setup(t, driver);
  await pay();
  const { id } = await owner.call("create", { workspace, name: "Atlas", kind: "atom", size: "small" });
  await store.run("UPDATE machines SET deadline=? WHERE id=?", now() - 1, id);
  await owner.call("send", { workspace, id, prompt: "too late" }, 409);
  await fleet.sweep();
  assert.deepEqual(stopped, [[id, false]]);
  await owner.call("resume", { workspace, id });
  await close();
  assert.deepEqual(stopped, [[id, false], [id, false]]);
});

test("one owner connection follows two machines, including a teammate resume, rotation and revocation", async t => {
  const running = new Map();
  const driver = {
    requiresModel: true,
    async start(m, repo, deadline, key, save, github) {
      await save("vm");
      running.set(m.id, { key, github });
      return "session";
    },
    async stop(m) { running.delete(m.id); },
  };
  const { owner, workspace, pay, account, join, store } = await setup(t, driver);
  const a = "sk-ant-api-" + secret();
  const b = "sk-ant-api-" + secret();
  const git = secret();
  const input = { workspace, name: "June", size: "small", kind: "atom" };
  const provider = "anthropic";
  await pay();
  const guest = await account("guest");
  await join(guest);
  await owner.call("create", { ...input, key: a }, 409);
  await owner.call("connect", { provider, key: "sk-ant-oat-" + secret() }, 400);
  const { version } = await owner.call("connect", { provider, key: a });
  await owner.call("connect", { provider: "github", key: git });
  await owner.call("create", { ...input, harness: "codex", modelProvider: provider }, 400);
  await owner.call("create", { ...input, harness: "grok" }, 409);
  await guest.call("create", { ...input, creator: owner.id }, 409);
  const { id } = await owner.call("create", input);
  const { id: second } = await owner.call("create", { ...input, harness: "pi" });
  await owner.call("share", { workspace, id, audience: "workspace", users: [] });
  await guest.call("stop", { workspace, id });
  await guest.call("connect", { provider, key: b });
  await guest.call("resume", { workspace, id, key: b });
  assert.equal(await running.get(id).github(), git);
  assert.equal(await running.get(id).key(), a);
  assert.equal(await running.get(second).key(), a);
  const summary = await owner.call("overview");
  assert.equal(summary.versions.anthropic, version);
  assert(!JSON.stringify(summary).includes(a));
  assert(!JSON.stringify(summary).includes(git));
  assert(!Buffer.from((await store.one("SELECT ciphertext FROM provider_connections WHERE owner=? AND provider=?", owner.id, provider)).ciphertext).includes(a));
  assert.equal(await (await connections(store, secret())).read(owner.id, provider), null);
  const { version: next } = await owner.call("connect", { provider, key: b });
  assert.notEqual(next, version);
  assert.equal(await running.get(id).key(), b);
  assert.equal(await running.get(second).key(), b);
  await owner.call("disconnect", { provider: "github" });
  assert.equal(await running.get(id).github(), null);
  await owner.call("disconnect", { provider });
  assert.equal(running.size, 0);
  assert.deepEqual((await guest.call("overview")).connections, [provider]);
  await guest.call("resume", { workspace, id }, 409);
});

test("each built-in agent gets a scoped runtime and provider route", async t => {
  const routes = { anthropic: "messages", openai: "responses", xai: "responses", mistral: "chat/completions", vercel: "chat/completions" };
  for (const [harness, providers] of Object.entries(agents)) for (const provider of providers) {
    const key = secret();
    const path = "/v1/" + routes[provider];
    const relay = await proxy(() => key, now() + 60, async (url, opts) => {
      assert(url.endsWith(path));
      assert.equal(opts.redirect, "error");
      if (provider === "anthropic") assert.equal(opts.headers["x-api-key"], key);
      else assert.equal(opts.headers.authorization, "Bearer " + key);
      return new Response("ok");
    }, provider);
    t.after(() => relay.close());
    const { install, launch } = runtime({ harness, modelProvider: provider }, relay.token);
    assert(!launch.includes(key));
    assert(launch.includes(relay.token));
    assert(launch.includes("127.0.0.1:7412"));
    assert.equal(spawnSync("sh", ["-n"], { input: install + "\n" + launch }).status, 0);
    const post = p => fetch("http://127.0.0.1:" + relay.port + p, { method: "POST",
      headers: { authorization: "Bearer " + relay.token }, body: JSON.stringify({ model: "claude-sonnet-4" }) });
    assert.equal((await post(path)).status, 200);
    assert.equal((await post("/v1/files")).status, 403);
    await verifyProvider(provider, key, async (_, { headers }) => {
      assert(Object.values(headers).some(h => h.includes(key)));
      return new Response("ok");
    });
  }
  await assert.rejects(verifyProvider("github", secret(), async () => new Response("", { status: 401 })), /rejected/);
});

test("GitHub read access ends after checkout and never authorizes push or another repo", async t => {
  const key = secret();
  const relay = await proxy(() => secret(), now() + 60, async (url, opts) => {
    assert(url.startsWith("https://github.com/acme/demo.git/"));
    assert.equal(opts.headers.authorization, "Basic " + Buffer.from("x-access-token:" + key).toString("base64"));
    return new Response("ok");
  }, "openai", { repo: "acme/demo", credential: () => key });
  t.after(() => relay.close());
  const call = (path, method = "POST") => fetch("http://127.0.0.1:" + relay.port + path,
    { method, headers: { authorization: "Bearer " + relay.token } });
  assert.equal((await call("/repo.git/info/refs?service=git-upload-pack", "GET")).status, 200);
  assert.equal((await call("/repo.git/git-upload-pack")).status, 200);
  assert.equal((await call("/repo.git/git-receive-pack")).status, 403);
  assert.equal((await call("/other.git/git-upload-pack")).status, 403);
  relay.finishClone();
  assert.equal((await call("/repo.git/git-upload-pack")).status, 403);
});

test("the model connection is for fresh inference only", async t => {
  let calls = 0;
  const relay = await proxy(() => secret(), now() + 60, async (_, req) => {
    assert.equal(JSON.parse(req.body).store, false);
    ++calls;
    return new Response("ok");
  }, "openai");
  t.after(() => relay.close());
  const post = data => fetch("http://127.0.0.1:" + relay.port + "/v1/responses", {
    method: "POST", headers: { authorization: "Bearer " + relay.token },
    body: JSON.stringify({ model: "model", ...data }),
  });
  assert.equal((await post({ previous_response_id: "old" })).status, 403);
  assert.equal((await post({ input: [{ content: [{ file_id: "file" }] }] })).status, 403);
  assert.equal((await post({ tools: [{ type: "file_search" }] })).status, 403);
  assert.equal((await post({ store: true, input: "test" })).status, 200);
  assert.equal(calls, 1);
});

test("connections require current paid membership, even when a provider was linked earlier", async t => {
  const { owner, workspace, pay, account, join, store } = await setup(t, { simulated: true, requiresModel: true });
  const input = { provider: "anthropic" };
  await owner.call("connect", input, 402);
  await pay();
  const member = await account("member");
  await member.call("connect", input, 402);
  await join(member);
  await member.call("connect", input);
  assert.deepEqual((await member.call("overview")).connections, ["anthropic"]);
  await owner.call("remove", { workspace, member: member.id });
  assert.deepEqual((await member.call("overview")).connections, []);
  await member.call("connect", input, 402);
  await owner.call("connect", input);
  await store.run("UPDATE workspaces SET expires=? WHERE id=?", now() - 1, workspace);
  assert.deepEqual((await owner.call("overview")).versions, {});
  await owner.call("connect", input, 402);
  await owner.call("disconnect", input);
});

test("workspace settings respect roles, personal defaults and invite revocation", async t => {
  const { owner, workspace, account, pay, join } = await setup(t);
  const guest = await account("guest");
  await pay();
  await join(guest);
  const current = async user => (await user.call("overview")).workspaces[0];
  const { code } = await owner.call("invite", { workspace });
  const invite = (await current(owner)).invites[0];
  assert.notEqual(invite.id, code);
  assert.deepEqual((await current(guest)).invites, []);
  for (const action of ["rename", "sharingDefault", "revoke", "deleteWorkspace"]) {
    await guest.call(action, { workspace, name: "Test", id: invite.id, audience: "workspace", confirm: "Team" }, 403);
  }
  await owner.call("revoke", { workspace, id: invite.id });
  await (await account("other")).call("join", { code }, 404);
  await owner.call("rename", { workspace, name: "Hydrogen" });
  await owner.call("sharingDefault", { workspace, audience: "workspace" });
  await guest.call("mySharing", { workspace, audience: "private" });
  assert.equal((await current(guest)).defaultSharing, "workspace");
  assert.equal((await current(guest)).mySharing, "private");
  assert.equal((await current(owner)).mySharing, "inherit");
  await owner.call("project", { workspace, repo: "org/test", audience: "workspace" });
  assert.equal((await current(guest)).projects.length, 1);
  await guest.call("leave", { workspace, confirm: "Team" }, 400);
  await guest.call("leave", { workspace, confirm: "Hydrogen" });
  assert.equal(await current(guest), undefined);
  await join(guest);
  assert.equal((await current(guest)).mySharing, "inherit");
});

test("workspace deletion requires confirmation, settled billing and stopped machines", async t => {
  const removed = [];
  const { owner, workspace, account, pay, join, url, store } = await setup(t, {
    async start(m, repo, deadline, key, save) { await save("vm"); return "session"; },
    async stop(m, remove) { if (remove) removed.push(m.id); },
  });
  const data = { workspace, confirm: "Team" };
  await owner.call("deleteWorkspace", { workspace }, 400);
  await owner.call("leave", data, 403);
  await owner.call("checkout", { workspace, plan: "plus" });
  await owner.call("deleteWorkspace", data, 409);
  await pay();
  await owner.call("deleteWorkspace", data, 409);
  const guest = await account("guest");
  await join(guest);
  const { id } = await guest.call("create", { workspace, size: "small", name: "test", kind: "task", audience: "workspace" });
  assert.equal((await owner.call("overview")).workspaces[0].machines[0].id, id);
  await guest.call("leave", data, 409);
  const portal = await owner.call("portal", { workspace });
  await fetch(url + portal.url, { method: "POST" });
  await store.run("UPDATE machines SET state='stopping' WHERE id=?", id);
  await owner.call("deleteWorkspace", data, 409);
  await store.run("UPDATE machines SET state='stopped' WHERE id=?", id);
  await owner.call("deleteWorkspace", data);
  assert.deepEqual(removed, [id]);
  for (const who of [owner, guest]) assert.deepEqual((await who.call("overview")).workspaces, []);
  await owner.call("sync", data, 403);
});

test("shared pages, issues and folders are scoped to active members and preserve conflicting drafts", async t => {
  const { owner, workspace, pay, account, join } = await setup(t);
  const guest = await account("writer");
  await owner.call("sharedList", { workspace }, 402);
  await pay();
  const { id: parent } = await owner.call("sharedWrite", { workspace, kind: "space", title: "Work" });
  await guest.call("sharedList", { workspace }, 403);
  await join(guest);
  const { id } = await guest.call("sharedWrite", { workspace, parent, kind: "page", title: "Notes", body: "First" });
  const page = await owner.call("sharedRead", { workspace, id });
  await owner.call("sharedWrite", { ...page, body: "Second" });
  await guest.call("sharedWrite", { ...page, body: "Third" }, 409);
  await owner.call("sharedDelete", { workspace, id: parent, revision: 1 }, 409);
  await guest.call("sharedWrite", { workspace, parent, kind: "canvas", title: "wrong parent" }, 400);
  await guest.call("sharedWrite", { workspace, kind: "issue", title: "Fix", assignee: owner.id });
  const rows = await owner.call("sharedList", { workspace });
  assert.equal(rows.find(r => r.kind === "issue").assignee, owner.id);
  await owner.call("remove", { workspace, member: guest.id });
  await guest.call("sharedRead", { workspace, id }, 403);
});

test("two people and two independent Cloud Atoms edit one canvas, conflicting writes never silently win", async t => {
  const { owner, workspace, pay, account, join } = await setup(t, await local());
  await pay();
  const guest = await account("designer");
  await join(guest);
  const { id: parent } = await owner.call("sharedWrite", { workspace, kind: "folder", title: "Design" });
  const { id } = await guest.call("sharedWrite", { workspace, parent, kind: "canvas", title: "Canvas" });
  const read = async () => (await guest.call("sharedRead", { workspace, id })).body;
  const previous = await read();
  const edit = (values) => {
    const doc = JSON.parse(previous);
    Object.assign(doc.pages[0], values);
    return { workspace, id, previous, content: JSON.stringify(doc) };
  };
  await owner.call("canvasSave", edit({ name: "Cover" }));
  await guest.call("canvasSave", edit({ background: "#ffffff" }));
  await owner.call("canvasSave", edit({ name: "Wrong" }), 409);
  const page = JSON.parse(await read()).pages[0];
  assert.equal(page.name, "Cover");
  assert.equal(page.background, "#ffffff");
  await owner.call("connect", { provider: "anthropic" });
  const create = async name => (await owner.call("create", { workspace, size: "small", kind: "atom", name })).id;
  const agents = await Promise.all([create("A"), create("B")]);
  await guest.call("canvasAgent", { workspace, id, atom: agents[0], prompt: "Add text" }, 403);
  for (const atom of agents) {
    for (let n = 0; n < 40 && (await owner.call("read", { workspace, id: atom })).working; n++) await wait(100);
  }
  await Promise.all(agents.map(atom => owner.call("canvasAgent", { workspace, id, atom, prompt: "Add text" })));
  assert.equal(JSON.parse(await read()).elements.length, 2);
});

test("schedule acceptance, single dispatch, daily caps, task completion and member removal", async t => {
  const { owner, workspace, pay, account, join, scheduler, store } = await setup(t, await local());
  await pay();
  const runner = await account("runner");
  await join(runner);
  await runner.call("connect", { provider: "anthropic" });
  const spec = { workspace, runner: runner.id, name: "Report", prompt: "Check status", size: "small", harness: "claude_code", provider: "anthropic", interval: 900, cap: 1 };
  const { id } = await owner.call("scheduleCreate", spec);
  const target = { workspace, id };
  await owner.call("scheduleEnable", target, 403);
  await runner.call("scheduleRun", target, 409);
  await runner.call("scheduleEnable", target);
  await owner.call("scheduleRun", target, 403);
  await store.run("UPDATE schedules SET due=0 WHERE id=?", id);
  await Promise.all([scheduler.tick(), scheduler.tick()]);
  const current = async () => (await runner.call("scheduleList", { workspace })).find(j => j.id === id);
  assert.equal((await current()).history.length, 1);
  await runner.call("scheduleRun", target, 409);
  for (let n = 0; n < 20 && !(await current()).history[0].finished; n++) { await wait(100); await scheduler.tick(); }
  assert.equal((await current()).history[0].state, "Completed");
  assert.equal((await runner.call("overview")).workspaces[0].machines[0].state, "stopped");
  const { id: atom } = await runner.call("create", { workspace, name: "Scout", size: "small", kind: "atom" });
  await owner.call("scheduleCreate", { ...spec, atom }, 403);
  await runner.call("share", { workspace, id: atom, audience: "workspace", users: [] });
  const repeated = await owner.call("scheduleCreate", { ...spec, atom });
  await runner.call("scheduleEnable", { ...repeated, workspace });
  await wait(400);
  await runner.call("scheduleRun", { ...repeated, workspace });
  await owner.call("remove", { workspace, member: runner.id });
  assert((await owner.call("scheduleList", { workspace })).every(j => j.state === "Paused"));
});

test("auth, sharing, source choices and schedules survive restarting the Cloud API", async t => {
  const folder = await mkdtemp(joinPath(tmpdir(), "carbon-restart-"));
  const { owner, workspace, pay, account, join, restart } = await setup(t, {}, joinPath(folder, "test.sqlite"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await pay();
  const writer = await account("writer");
  await join(writer);
  const github = { tracker: "github", id: "org/test", name: "org/test" };
  const linear = { tracker: "linear", id: "team-123", name: "Engineering" };
  await writer.call("issueSource", { workspace, ...github }, 403);
  for (const source of [github, linear]) await owner.call("issueSource", { workspace, ...source, token: "never store this" });
  const doc = await writer.call("sharedWrite", { workspace, kind: "page", title: "Test", body: "Persistent" });
  await owner.call("scheduleCreate", { workspace, name: "Report", prompt: "Check status", size: "small", harness: "claude_code", provider: "anthropic", interval: 86400, cap: 1 });
  await restart();
  const team = (await writer.call("overview")).workspaces[0];
  assert.deepEqual(team.sources.sort((a,b) => a.tracker.localeCompare(b.tracker)), [github, linear]);
  assert.equal((await owner.call("sharedRead", { workspace, ...doc })).body, "Persistent");
  assert.equal((await writer.call("scheduleList", { workspace }))[0].runner, owner.id);
  await owner.call("issueSource", { workspace, ...linear, remove: true });
  assert.deepEqual((await writer.call("overview")).workspaces[0].sources, [github]);
});

test("shared local transcripts remain read-only, scoped to members and revocable", async t => {
  const { owner, workspace, pay, account, join } = await setup(t);
  const a = await account("reader"), b = await account("other");
  await pay();
  await join(a);
  await join(b);
  const labels = { folders: ["Review"], tags: ["UI"] };
  const create = { workspace, name: "Review", audience: "specific", users: [a.id], labels };
  await owner.call("transcriptCreate", { ...create, users: ["unknown"] }, 400);
  const { id } = await owner.call("transcriptCreate", create);
  const list = async user => (await user.call("overview")).workspaces[0].transcripts;
  assert.equal((await list(owner)).length, 1);
  assert.deepEqual((await list(a))[0].labels, labels);
  assert.deepEqual(await list(b), []);
  const messages = ["user", "tool", "output", "assistant"].map(role => ({ role, text: role }));
  await owner.call("transcriptSync", { workspace, id, messages });
  assert.deepEqual((await a.call("transcriptRead", { workspace, id })).messages, messages);
  await b.call("transcriptRead", { workspace, id }, 403);
  await a.call("transcriptSync", { workspace, id, messages: [] }, 403);
  await a.call("transcriptDelete", { workspace, id }, 403);
  await owner.call("share", { workspace, id, audience: "workspace", users: [] });
  assert.equal((await list(b)).length, 1);
  await owner.call("remove", { workspace, member: a.id });
  await a.call("transcriptRead", { workspace, id }, 403);
  await owner.call("transcriptDelete", { workspace, id });
  await owner.call("transcriptSync", { workspace, id, messages }, 403);
  assert.deepEqual(await list(b), []);
});

test("Cloud launch honors plan and fleet, task settings, masked project variables and personal overrides", async t => {
  const starts = [];
  const driver = { async start(m) { starts.push(m); return "session"; }, async stop() {} };
  const { owner, workspace, pay, store, join, account } = await setup(t, driver);
  await pay();
  const member = await account("member");
  await join(member);
  const { id: project } = await owner.call("project", { workspace, repo: "org/test", audience: "workspace" });
  const task = { workspace, project, branch: "feature/one", kind: "task", name: "Test", size: "small",
    audience: "specific", users: [member.id], model: "sonnet", fast: true, effort: "high", permissionMode: "plan" };
  await owner.call("create", { ...task, size: "xlarge" }, 402);
  await owner.call("create", { ...task, size: "xxlarge" }, 409);
  await owner.call("create", { ...task, branch: "-bad" }, 400);
  await owner.call("create", { ...task, users: ["unknown"] }, 400);
  assert.equal(starts.length, 0);
  assert.deepEqual((await owner.call("overview")).workspaces[0].machines, []);
  const config = { workspace, project };
  const variable = { ...config, edit: "variable", name: "APP_TOKEN", value: "shared-value", shared: true };
  await member.call("projectConfig", variable, 403);
  await owner.call("projectConfig", variable);
  await owner.call("projectConfig", { ...variable, shared: false, value: "private-value" });
  await owner.call("projectConfig", { ...variable, name: "PATH" }, 400);
  await owner.call("projectConfig", { ...config, edit: "setup", setup: "echo setup", startup: "echo start", snapshots: true });
  await owner.call("projectConfig", { ...config, edit: "mcp", name: "docs", url: "https://example.com/mcp" });
  assert.deepEqual((await member.call("projectConfig", config)).variables, []);
  assert(!JSON.stringify(await owner.call("projectConfig", config)).includes("private-value"));
  assert(!JSON.stringify(await store.all("SELECT data FROM project_config")).includes("-value"));
  const { id } = await owner.call("create", task);
  const m = starts[0];
  for (const key of ["branch", "fast", "effort", "permissionMode", "model"]) assert.equal(m[key], task[key]);
  assert.equal(m.config.variables.APP_TOKEN, "private-value");
  assert.equal(m.config.servers[0].name, "docs");
  assert.equal(m.config.setup, "echo setup");
  await m.config.builtSnapshot();
  await owner.call("create", task);
  assert(starts[1].config.restore);
  assert.equal((await member.call("overview")).workspaces[0].machines.some(row => row.id === id), true);
  await member.call("create", { ...task, users: [owner.id] });
  assert.equal(starts[2].config.variables.APP_TOKEN, "shared-value");
  assert(!starts[2].config.restore);
  await store.run("UPDATE workspaces SET plan='pro' WHERE id=?", workspace);
  await owner.call("create", { ...task, size: "xlarge" });
  await owner.call("create", { ...task, size: "xxlarge" }, 409);
});

test("profile sessions, invitation restrictions, member roles, activity and configurable issues", async t => {
  const { owner, workspace, pay, account, join } = await setup(t);
  await pay();
  const details = await owner.call("accountDetails");
  assert(details.providers.includes("credential"));
  assert(details.sessions[0].current);
  assert(!("token" in details.sessions[0]));
  await owner.call("accountDetails", { revoke: details.sessions[0].id }, 400);
  const a = await account("admin");
  const b = await account("reader");
  const { codes } = await owner.call("invite", { workspace, emails: a.email + ", " + b.email });
  await b.call("join", { code: codes[0].code }, 403);
  await a.call("join", { code: codes[0].code });
  await join(b);
  await owner.call("role", { workspace, member: a.id, role: "admin" });
  await a.call("invite", { workspace });
  await a.call("role", { workspace, member: b.id, role: "admin" }, 403);
  await b.call("activity", { workspace }, 403);
  const flow = { workspace, prefix: "cbn", states: ["Todo", "Done"], labels: ["Bug"] };
  await owner.call("workflow", flow);
  const { id } = await b.call("sharedWrite", { workspace, kind: "issue", title: "sensitive title", labels: ["Bug"] });
  const issue = await b.call("sharedRead", { workspace, id });
  assert.equal(issue.number, 1);
  assert.equal(issue.state, "Todo");
  assert.deepEqual(issue.labels, ["Bug"]);
  await owner.call("workflow", { ...flow, labels: [] }, 409);
  await a.call("sharedWrite", { workspace, kind: "issue", title: "test", state: "Open" }, 400);
  const events = await a.call("activity", { workspace });
  assert(events.some(e => e.actor === owner.id && e.action.includes("issue")));
  assert(!JSON.stringify(events).includes("sensitive title"));
  await owner.call("remove", { workspace, member: a.id });
  await join(a);
  await a.call("activity", { workspace }, 403);
});

test("project defaults, archive guard, encrypted folder copies and usage", async t => {
  const driver = { start: async (m) => {
    assert.equal(m.size, "default");
    assert.equal(m.config.files[0].content, "aGVsbG8=");
    assert.equal(m.prompt, "Test first\n\nHello");
    return "demo";
  }, stop: async () => {} };
  const { owner, workspace, pay, account, join, store } = await setup(t, driver);
  await pay();
  const reader = await account("reader");
  await join(reader);
  const { id } = await owner.call("project", { workspace, name: "Folder", audience: "workspace" });
  await owner.call("projectSettings", { workspace, id, instructions: "Test first", size: "default" });
  const input = { workspace, project: id, confirm: true, files: [{ path: "src/hello", content: "aGVsbG8=" }] };
  await reader.call("projectFiles", input, 403);
  await owner.call("projectFiles", { ...input, confirm: false }, 400);
  for (const path of ["../a", ".env", "src/.git/config", "/etc/test", "src\\external"]) {
    await owner.call("projectFiles", { ...input, files: [{ path, content: "YQ==" }] }, 400);
  }
  await owner.call("projectFiles", input);
  assert(!(await store.one("SELECT data FROM project_config WHERE project=?", id)).data.includes("aGVsbG8="));
  const { id: machine } = await owner.call("create", { workspace, project: id, kind: "task", name: "Hello" });
  assert.equal((await owner.call("usage", { workspace })).length, 1);
  assert.deepEqual(await reader.call("usage", { workspace }), []);
  await owner.call("projectSettings", { workspace, id, archived: true }, 409);
  await owner.call("stop", { workspace, id: machine });
  await owner.call("projectSettings", { workspace, id, archived: true });
  await owner.call("resume", { workspace, id: machine }, 409);
  await owner.call("projectSettings", { workspace, id, archived: false });
  await owner.call("projectFiles", { ...input, remove: true });
  assert.equal((await owner.call("overview")).workspaces[0].projects[0].fileCount, null);
});

test("review worker only posts a completed review once, against the matching PR head", async t => {
  const pr = { number: 7, state: "open", base: { ref: "main" }, head: { sha: "abc" }, title: "Change", labels: [], user: { login: "contributor" } };
  const posted = [];
  let done = false;
  const driver = { simulated: true, requiresModel: true, async github(url, opts) {
    if (opts.body) { posted.push(JSON.parse(opts.body)); return Response.json({ html_url: "https://github.com/example/repo/pull/7" }); }
    if (url.includes("/files?")) return Response.json([{ filename: "src/a", patch: "+line" }]);
    if (url.includes("/pulls?")) return Response.json([pr]);
    if (url.endsWith("/7")) return Response.json(pr);
    return Response.json({ permissions: { push: true } });
  }, start: async () => "review", stop: async () => {}, chat: async () => ({
    working: !done, lastTurn: done ? "success" : undefined, messages: [{ role: "user", text: "prompt" }, { role: "assistant", text: "Result" }],
  }) };
  const { owner, workspace, pay, reviewer, store } = await setup(t, driver);
  await pay();
  for (const provider of ["github", "anthropic"]) await owner.call("connect", { provider });
  const { id: project } = await owner.call("project", { workspace, repo: "example/repo" });
  const settings = { workspace, project, enabled: true, harness: "claude_code", provider: "anthropic", cap: 2 };
  await owner.call("reviewSettings", settings, 400);
  await owner.call("reviewSettings", { ...settings, publish: true });
  await reviewer.tick();
  await reviewer.tick();
  assert.equal(posted.length, 0);
  done = true;
  await reviewer.tick();
  assert.deepEqual(posted, [{ event: "COMMENT", commit_id: "abc", body: "Automated review by Carbon\n\nResult" }]);
  await store.run("UPDATE review_settings SET due=0");
  await reviewer.tick();
  assert.equal((await owner.call("reviewSettings", { workspace, project })).history.length, 1);
  pr.head.sha = "def";
  await store.run("UPDATE review_settings SET due=0");
  await reviewer.tick();
  pr.head.sha = "ghi";
  await reviewer.tick();
  assert.equal(posted.length, 1);
  assert((await owner.call("reviewSettings", { workspace, project })).history.some(r => r.state === "Superseded"));
});

test("the dev review runs to completion on the local agent without an external post", async t => {
  const { owner, workspace, pay, reviewer } = await setup(t, await local());
  await pay();
  for (const provider of ["github", "anthropic"]) await owner.call("connect", { provider });
  const { id: project } = await owner.call("project", { workspace, repo: "example/repo" });
  const read = () => owner.call("reviewSettings", { workspace, project });
  await owner.call("reviewSettings", { workspace, project, enabled: true, publish: true, cap: 1, harness: "claude_code", provider: "anthropic" });
  await reviewer.tick();
  for (let i = 0; i < 30 && (await read()).history[0]?.state === "Reviewing"; i++) {
    await wait(100);
    await reviewer.tick();
  }
  assert.equal((await read()).history[0].state, "Simulated");
  assert.equal((await owner.call("overview")).workspaces[0].machines[0].state, "stopped");
});
