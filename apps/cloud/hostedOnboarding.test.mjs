import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { hostedFixture } from "./fixture-hosted.mjs";
import { deployment } from "./splitDeployment.mjs";
import { secret } from "./store.mjs";

test("verified hosted signup, checkout and private setup reach a worker without database provisioning",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
    let code, session;
    const f = await hostedFixture({ mail: data => { code = data.code; } });
    t.after(f.close);
    async function post(path, body, expected = 200, token = session) {
      const response = await fetch((path === "provision" ? f.setup : f.api) + "/" + path, {
        method: "POST", headers: { Origin: "tauri://localhost", "Content-Type": "application/json",
          ...token && { Authorization: "Bearer " + token } }, body: JSON.stringify(body) });
      const result = await response.json();
      assert.equal(response.status, expected, `${path}: ${response.status} ${result.message ?? ""}`);
      if (path === "api/auth/sign-in/email") session = response.headers.get("set-auth-token");
      return result;
    }
    async function deliver(event, status) {
      const result = await fetch(f.billing + "/polar", { method: "POST", ...event });
      assert.equal(result.status, status);
    }
    const { store } = f.owner;
    assert.equal((await f.owner.stats()).version, 5);
    const catalog = await (await fetch(f.api + "/plans")).json();
    assert.deepEqual(catalog.sizes.filter(s => s.available).map(s => s.id), ["small"]);
    const login = { email: "owner@example.test", password: secret() };
    await post("onboarding/start", { email: login.email });
    await post("onboarding/finish", { ...login, name: "Sam", code: secret() }, 400);
    await post("onboarding/finish", { ...login, name: "Sam", code });
    await post("api/auth/sign-in/email", login);
    assert(session);
    const { id: workspace } = await post("onboarding/workspace", { name: "Studio" });
    const overview = () => post("overview", {});
    const ticket = async () => (await post("onboarding/setup", { workspace })).ticket;
    assert((await overview()).hosted.setup);
    await post("onboarding/setup", { workspace }, 402);
    const { url } = await post("checkout", { workspace, plan: "plus" });
    assert.equal(new URL(url).origin, f.url);
    const redeem = () => fetch(f.billing + new URL(url).pathname, { redirect: "manual" });
    const redirect = await redeem();
    assert.equal(redirect.status, 303);
    assert.equal(new URL(redirect.headers.get("location")).origin, "https://polar.sh");
    assert.equal((await redeem()).status, 404);
    const event = f.polar.pay(workspace);
    await deliver({ ...event, body: event.body + " " }, 400);
    assert.equal((await overview()).workspaces[0].plan, null);
    await deliver(event, 204);
    await deliver(event, 409);
    assert.equal((await overview()).workspaces[0].plan, "plus");
    const data = { repo: "studio/demo", branch: "", initialize: "pnpm install --frozen-lockfile",
      variables: { CONFIG_VALUE: secret() }, github: secret(), anthropic: "sk-ant-api-" + secret() };
    await post("provision", data, 401);
    await post("provision", { ...data, variables: { PATH: "invalid" } }, 400, await ticket());
    await post("provision", { ...data, initialize: `echo ${data.github}` }, 400, await ticket());
    await post("provision", { ...data, branch: data.anthropic }, 400, await ticket());
    await post("provision", { ...data, github: data.anthropic }, 400, await ticket());
    await post("provision", { ...data, branch: "missing" }, 409, await ticket());
    await post("provision", { ...data, anthropic: "sk-ant-api-rejected" }, 400, await ticket());
    assert.deepEqual((await overview()).connections, []);
    const old = await ticket();
    await post("api/auth/sign-out", {});
    await post("provision", data, 403, old);
    await post("api/auth/sign-in/email", login);
    const token = await ticket();
    const { id: project } = await post("provision", data, 200, token);
    await post("provision", data, 403, token);
    const current = await overview();
    assert.deepEqual(current.sizes, catalog.sizes);
    const p = current.workspaces[0].projects[0];
    assert.equal(p.id, project);
    assert.equal(p.audience, "private");
    assert.equal(p.branch, "main");
    await post("provision", { ...data, github: secret() }, 409, await ticket());
    await post("provision", { repo: data.repo }, 409, await ticket());
    assert.deepEqual((await overview()).versions, current.versions);
    for (const value of [data.anthropic, data.github, data.variables.CONFIG_VALUE, data.initialize]) {
      assert(!JSON.stringify(current).includes(value));
      assert(!(await store.one("SELECT data FROM project_config WHERE project=?", project)).data.includes(value));
    }
    const consent = { model: current.versions.anthropic, github: current.versions.github, weight: 1, copy: null, branch: p.branch, setup: 0 };
    const scope = { workspace, project };
    const task = { ...scope, consent, prompt: "Inspect the project", requestId: randomUUID(), size: "small" };
    await post("desktop/create", { ...task, size: "default", consent: { ...consent, weight: 2 } }, 403);
    await post("desktop/create", task, 202);
    await f.worker.drain();
    const receipt = await post("desktop/receipt", { ...scope, requestId: task.requestId });
    assert.equal(receipt.status, 201);
    assert.deepEqual(f.launches, [{ repo: data.repo, branch: "main", variables: data.variables, setup: data.initialize }]);
    assert.deepEqual(await post("desktop/create", task), receipt);
    assert.equal((await store.all("SELECT id FROM usage")).length, 1);
    const revoked = await ticket();
    const { get } = f.polar.api.subscriptions;
    f.polar.api.subscriptions.get = async () => { throw new Error("temporarily unavailable"); };
    await deliver(f.polar.signed(workspace), 502);
    f.polar.api.subscriptions.get = get;
    const interrupted = (await overview()).workspaces[0];
    assert.equal(interrupted.plan, null);
    assert.equal(interrupted.billing, false);
    assert.equal(interrupted.portalAvailable, true);
    const portal = await post("portal", { workspace });
    assert.equal((await fetch(f.billing + new URL(portal.url).pathname, { redirect: "manual" })).status, 303);
    await deliver(f.polar.signed(workspace), 204);
    f.polar.customers.get(workspace).active_subscriptions = [];
    await deliver(f.polar.signed(workspace), 204);
    await post("provision", data, 402, revoked);
    await post("desktop/read", { ...scope, id: receipt.taskId }, 402);
    await f.worker.maintain();
    assert.equal((await store.one("SELECT state FROM machines")).state, "stopped");
    const renewal = await post("checkout", { workspace, plan: "pro" });
    const reopened = await fetch(f.billing + new URL(renewal.url).pathname, { redirect: "manual" });
    assert.equal(reopened.status, 303);
    assert.equal((await overview()).workspaces[0].plan, null);
    await deliver(f.polar.pay(workspace), 204);
    const renewed = await overview();
    assert.equal(renewed.workspaces[0].plan, "pro");
    assert.deepEqual(renewed.versions, current.versions);
    await store.run("UPDATE split_runtime SET expires=0");
    assert.equal((await overview()).sizes.some(s => s.available), false);
    await assert.rejects(deployment({ ...f.apiConfig, approveHosted: undefined }), /disabled/);
    await assert.rejects(deployment({ ...f.setupConfig, approveHosted: undefined }), /disabled/);
    await assert.rejects(deployment({ ...f.billingConfig, approveHosted: undefined }), /disabled/);
    await assert.rejects(deployment({ ...f.apiConfig, organizationId: randomUUID() }), /configuration mismatch/);
    await assert.rejects(deployment({ ...f.apiConfig, encryptionSecret: secret() }), /worker secrets/);
    await assert.rejects(deployment({ ...f.billingConfig, organizationId: randomUUID() }), /organization/);
    await assert.rejects(deployment({ ...f.setupConfig, identitySecret: secret() }), /Isolate/);
    for (const [role, sql] of [["api","SELECT ciphertext FROM provider_connections"], ["api","SELECT data FROM project_config"],
      ["setup","SELECT token FROM session"], ["setup","UPDATE workspaces SET plan='max'"],
      ["setup","UPDATE provider_connections SET ciphertext=NULL"], ["setup","SELECT * FROM dispatch_jobs"],
      ["billing","SELECT * FROM split_setup_tickets"]]) {
      const client = new pg.Client({ connectionString: f.db(role) });
      await client.connect();
      try { await assert.rejects(client.query(sql), { code: "42501" }); }
      finally { await client.end(); }
    }
  });
