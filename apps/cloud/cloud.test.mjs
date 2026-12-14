import { test } from "node:test";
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

async function setup(t, driver = {}) {
  const polar = fixturePolar("");
  const app = await service({
    url: "http://127.0.0.1:4719", origins: ["tauri://localhost"], file: ":memory:", authSecret: secret(),
    polar, driver, social: { github: { clientId: "test", clientSecret: secret() }, google: { clientId: "test", clientSecret: secret() } },
  });
  t.after(() => app.close());
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const url = "http://127.0.0.1:" + app.server.address().port;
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
  return { ...app, workspace, owner, account, post, url, polar, pay, join };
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
  const token = (await (await post(exchange, {}, verifier)).json()).token;
  assert.equal((await post("overview", {}, token)).status, 200);
  assert.equal((await post(exchange, {}, verifier)).status, 401);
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
  await owner.call("connect", { provider: "anthropic" });
  await pay();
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
  await wait(400);
  const { messages } = await owner.call("read", { workspace, id });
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
  const driver = { async start(m, repo, deadline, key, save) { save("vm"); await wait(20); return "session"; }, async stop() {} };
  const { owner, workspace, pay, store, polar, url } = await setup(t, driver);
  await pay();
  const input = { workspace, size: "large", kind: "task", name: "Run tests" };
  const { id } = await owner.call("create", input);
  assert.equal((await owner.call("overview")).workspaces[0].reserved, 7200);
  await owner.call("stop", { workspace, id });
  store.run("UPDATE usage SET started=?,end=? WHERE machine=?", now() - 449930, now(), id);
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
  assert.equal(checkout.amount, 20000);
  await owner.call("sync", { workspace });
  const current = async () => (await owner.call("overview")).workspaces[0];
  assert.equal((await current()).plan, null);
  checkout.status = "succeeded";
  const subscription = {
    id: "subscription", product_id: checkout.product_id, amount: 20000, status: "active",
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
  subscription.amount = 20000;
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
      save("vm");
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
    async start(m, repo, deadline, key, save) { save("failed-vm"); throw new Error("setup failed"); },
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

test("a private cloud task runs in carbon-serve and cannot be shared or read from another workspace", async t => {
  const { owner, workspace, pay, join, account } = await setup(t, await local());
  await owner.call("connect", { provider: "anthropic" });
  await pay("pro");
  const guest = await account("guest");
  await join(guest);
  const name = "Check this change. ".repeat(20).trim();
  const { id } = await owner.call("create", { workspace, kind: "task", name, size: "default" });
  await owner.call("share", { workspace, id, audience: "workspace", users: [] }, 403);
  await guest.call("read", { workspace, id }, 403);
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
    async start(m, repo, deadline, key, save) { save("vm"); return "session"; },
    async stop(m, remove) { stopped.push([m.id, remove]); },
  };
  const { owner, workspace, pay, store, fleet, close } = await setup(t, driver);
  await pay();
  const { id } = await owner.call("create", { workspace, name: "Atlas", kind: "atom", size: "small" });
  store.run("UPDATE machines SET deadline=? WHERE id=?", now() - 1, id);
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
      save("vm");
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
  assert.equal(running.get(id).github(), git);
  assert.equal(running.get(id).key(), a);
  assert.equal(running.get(second).key(), a);
  const summary = await owner.call("overview");
  assert.equal(summary.versions.anthropic, version);
  assert(!JSON.stringify(summary).includes(a));
  assert(!JSON.stringify(summary).includes(git));
  assert(!Buffer.from(store.one("SELECT ciphertext FROM provider_connections WHERE owner=? AND provider=?", owner.id, provider).ciphertext).includes(a));
  assert.equal(connections(store, secret()).read(owner.id, provider), null);
  const { version: next } = await owner.call("connect", { provider, key: b });
  assert.notEqual(next, version);
  assert.equal(running.get(id).key(), b);
  assert.equal(running.get(second).key(), b);
  await owner.call("disconnect", { provider: "github" });
  assert.equal(running.get(id).github(), null);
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
