import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { connections } from "./connections.mjs";
import { desktopFixture } from "./fixture-desktop.mjs";
import { privateWorker } from "./splitWorker.mjs";
import { hostedApi } from "./splitApi.mjs";
import { deployment } from "./splitDeployment.mjs";
import { secret } from "./store.mjs";

test("desktop registration and checkout require a signed event, and cancellation blocks queued and new tasks",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
    const origin = "http://127.0.0.1:1585";
    const mail = [];
    const f = await desktopFixture({ desktopOrigin: origin, mail: value => mail.push(value) });
    let worker, session;
    t.after(async () => {
      try { await worker?.close(); }
      finally { await f.close(); }
    });
    const call = async (path, data, expected = 200, token = session) => {
      const response = await fetch(f.url + "/" + path, { method: data ? "POST" : "GET", redirect: "error",
        headers: { origin, "content-type": "application/json", ...(token && { authorization: "Bearer " + token }) },
        body: data && JSON.stringify(data) });
      assert.equal(response.status, expected, `${path} returned ${response.status}`);
      assert.equal(response.headers.get("access-control-allow-origin"), origin);
      if (path === "api/auth/sign-in/email") {
        assert.match(response.headers.get("access-control-expose-headers"), /set-auth-token/i);
        session = response.headers.get("set-auth-token");
        assert(session);
      }
      return response.json();
    };
    for (const desktop of [origin, "tauri://localhost", "https://tauri.localhost", "http://tauri.localhost"]) {
      const preflight = await fetch(f.url + "/overview", { method: "OPTIONS", headers: { origin: desktop } });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get("access-control-allow-origin"), desktop);
      assert.match(preflight.headers.get("access-control-allow-headers"), /authorization/i);
    }
    for (const other of ["null", "https://example.test", origin + "0"]) {
      const res = await fetch(f.url + "/plans", { headers: { origin: other } });
      assert.equal(res.status, 403);
      assert.equal(res.headers.get("access-control-allow-origin"), null);
    }
    const catalog = await call("plans");
    assert.deepEqual(catalog.sandbox, { enrollment: true, checkout: true });
    assert.equal(catalog.compute, false);
    await assert.rejects(hostedApi({ ...f.apiConfig, billingUrl: f.billingUrl + "/" }), /billing origin/);
    await assert.rejects(hostedApi({ ...f.apiConfig, billingUrl: undefined }), /configuration mismatch/);
    await assert.rejects(hostedApi({ ...f.apiConfig, desktopOrigin: "https://example.test" }), /loopback/);
    const reader = await deployment(f.workerConfig);
    try {
      await assert.rejects(reader.store.all("SELECT * FROM split_checkout_tickets"), { code: "42501" });
    } finally { await reader.close(); }
    assert.deepEqual(catalog.plans.map(p => [p.dollars, p.minutes]), [[20,30000],[100,150000],[200,300000]]);
    const login = { email: "owner@example.test", password: secret() };
    await call("onboarding/start", { email: login.email });
    await call("onboarding/finish", { ...login, name: "Owner", code: mail[0].code });
    await call("api/auth/sign-in/email", login);
    const { id: workspace } = await call("onboarding/workspace", { name: "Studio" });
    const overview = () => call("overview", {});
    const current = async () => (await overview()).workspaces[0];
    assert.equal((await current()).plan, null);
    await call("sync", { workspace }, 404);
    await call("checkout", { workspace, plan: "plus" }, 401, "");
    async function open(action, plan) {
      const { url } = await call(action, { workspace, plan });
      assert.equal(new URL(url).origin, f.billingUrl);
      const response = await fetch(url, { redirect: "manual" });
      assert.equal(response.status, 303);
      assert.equal(response.headers.get("referrer-policy"), "no-referrer");
      assert.equal((await fetch(url, { redirect: "manual" })).status, 404);
      const location = response.headers.get("location");
      assert.equal(new URL(location).origin, f.billingUrl);
      return location;
    }
    const checkout = await open("checkout", "plus");
    assert.equal((await fetch(checkout)).status, 200);
    assert.equal((await fetch(f.url + "/return?success=true")).status, 200);
    assert.equal((await current()).plan, null);
    assert.equal((await fetch(checkout, { method: "POST" })).status, 200);
    const paid = await current();
    assert.equal(paid.plan, "plus");
    assert(paid.verifiedUntil > Date.now() / 1000 && paid.verifiedUntil < paid.expires);
    const member = (await overview()).user.id, project = randomUUID();
    await f.store.run("INSERT INTO projects VALUES(?,?,?,'','private')", project, workspace, member);
    const model = await (await connections(f.store, f.encryptionSecret)).save(member, "anthropic", "sk-ant-api-" + secret());
    const { token } = await call("apiKeyCreate", { workspace, project, name: "Desktop fixture", days: 1, dailyLimit: 2,
      scopes: ["tasks:create","usage:read"], size: "small", harness: "claude_code", modelProvider: "anthropic",
      consent: { model, github: null, weight: 1, copy: null, branch: "", setup: 0 } });
    assert.equal((await call("api/v1/usage", null, 200, token)).available, 30000 * 60);
    const task = () => ({ requestId: randomUUID(), prompt: "Check before starting" });
    await call("api/v1/tasks", task(), 202, token);
    const portal = await open("portal");
    assert.equal((await fetch(portal, { method: "POST" })).status, 200);
    assert.equal((await current()).plan, null);
    await call("api/v1/tasks", task(), 402, token);
    let started = 0;
    worker = await privateWorker({ ...f.workerConfig, manual: true }, {
      simulated: true, requiresModel: true, async start() { started++; },
    });
    await worker.drain();
    assert.equal(started, 0);
    assert.equal((await worker.stats()).queue.failed, 1);
    assert.equal((await f.store.all("SELECT id FROM usage")).length, 0);
    await call("api/auth/sign-out", {});
    await call("overview", {}, 401);
  });
