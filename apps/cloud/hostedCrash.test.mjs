import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { hostedFixture } from "./fixture-hosted.mjs";
import { privateBoatWorker } from "./splitWorker.mjs";
import { fleetReport } from "./splitMonitor.mjs";
import { inventory } from "./boatInventory.mjs";
import { now, secret } from "./store.mjs";

const socket = process.env.CARBON_TEST_PG_SOCKET;

test("a v7 worker killed between allocation and save leaves exactly one recoverable reservation",
  { skip: !socket, timeout: 90000 }, async t => {
    let code, session;
    const f = await hostedFixture({ mail: value => { code = value.code; }, delivery: {}, createGuest: async () => ({ close() {} }) });
    t.after(f.close);
    const { store } = f.owner;
    async function post(path, body, token = session) {
      const result = await fetch((path === "provision" ? f.setup : f.api) + "/" + path, {
        method: "POST", headers: { "content-type": "application/json", origin: "tauri://localhost",
          ...token && { authorization: "Bearer " + token } }, body: JSON.stringify(body),
      });
      assert(result.ok, `${path}: ${result.status}`);
      if (path === "api/auth/sign-in/email") session = result.headers.get("set-auth-token");
      return result.json();
    }
    const login = { email: "owner@example.test", password: secret() };
    await post("onboarding/start", { email: login.email });
    await post("onboarding/finish", { ...login, name: "Worker test", code });
    await post("api/auth/sign-in/email", login);
    const { id: workspace } = await post("onboarding/workspace", { name: "Recovery" });
    const { url } = await post("checkout", { workspace, plan: "plus" });
    assert.equal((await fetch(f.billing + new URL(url).pathname, { redirect: "manual" })).status, 303);
    assert.equal((await fetch(f.billing + "/polar", { method: "POST", ...f.polar.pay(workspace) })).status, 204);
    const { ticket } = await post("onboarding/setup", { workspace });
    const { id: project } = await post("provision", { repo: "studio/demo", github: secret(), anthropic: "sk-ant-api-" + secret() }, ticket);
    const { versions } = await post("overview", {});
    const task = { workspace, project, size: "small", requestId: randomUUID(), prompt: "Test recovery",
      consent: { model: versions.anthropic, github: versions.github, weight: 1, branch: "main", setup: 0, copy: null } };
    assert.equal((await post("desktop/create", task)).state, "queued");
    await f.worker.close();
    const child = fork(new URL("./fixture-crash-worker.mjs", import.meta.url), [], {
      env: { USER: process.env.USER, PGPORT: process.env.PGPORT, CARBON_TEST_PG_SOCKET: socket },
      execArgv: [], timeout: 15000,
    });
    const exit = once(child, "exit");
    const allocated = once(child, "message");
    child.send(f.workerConfig);
    const [labels] = await Promise.race([allocated, exit]);
    assert(Array.isArray(labels), "Allocation did not start");
    child.kill("SIGKILL");
    assert.deepEqual(await exit, [null, "SIGKILL"]);
    const machine = await store.one("SELECT id,provider,state FROM machines");
    assert.equal(machine.state, "starting");
    assert.equal(machine.provider, null);
    const row = { id: "bx_lost", access: "owner", state: "running", labels: Object.fromEntries(labels.map(l => l.split("="))) };
    assert.equal(row.labels.carbon_cloud, machine.id);
    let items = [row];
    const page = () => ({ sandboxes: items, pageInfo: { hasMore: false, nextCursor: null, limit: 200 } });
    const report = () => fleetReport(store, f.workerConfig.deployment, inventory(f.workerConfig.deployment, page(), now()), true);
    await assert.rejects(f.restart(), /Another worker/);
    if (process.env.CARBON_TEST_REAL_LEASE === "1") {
      const { expires } = await store.one(`SELECT greatest(expires, "leaseUntil") AS expires FROM split_runtime, dispatch_jobs`);
      await wait(Math.max(0, expires + 1 - now()) * 1000);
    } else {
      await store.run("UPDATE split_runtime SET expires=0");
      await store.run(`UPDATE dispatch_jobs SET "leaseUntil"=0`);
    }
    const { alerts } = await report();
    assert.equal(alerts.workerOffline, 1);
    assert.equal(alerts.lostClaims, 1);
    assert.equal(alerts.providerMismatch, 1);
    const removed = [];
    const transport = {
      ...f.transport,
      async boat(op, ...args) {
        if (op === "limits") return f.transport.boat(op, ...args);
        if (op === "list") {
          assert.deepEqual(args, removed.length ? ["--all", "--json"] : ["--label", `carbon_cloud=${machine.id}`, "--json"]);
          return JSON.stringify(page());
        }
        assert.equal(op, "delete");
        assert.deepEqual(args, [row.id, "--yes"]);
        assert.equal((await store.one("SELECT provider FROM machines")).provider, row.id);
        removed.push(row.id);
        items = [{ ...row, labels: {} }];
      },
    };
    const first = await privateBoatWorker(f.workerConfig, transport);
    try {
      await first.drain();
      await first.maintain();
      assert.deepEqual(removed, [row.id]);
      assert.deepEqual(await store.one("SELECT state,provider FROM machines"), { state: "deleting", provider: row.id });
      assert.equal((await report()).alerts.providerMismatch, 1);
    } finally { await first.close(); }
    const replacement = await privateBoatWorker(f.workerConfig, transport);
    try {
      assert.equal((await store.one("SELECT state FROM machines")).state, "deleting");
      assert.equal((await store.one(`SELECT "end" AS until FROM usage`)).until > now(), true);
      items = [];
      await replacement.drain();
      await replacement.maintain();
      assert.deepEqual(removed, [row.id]);
      assert.equal((await store.one("SELECT state FROM machines")).state, "deleted");
      assert.equal((await store.one("SELECT state FROM dispatch_jobs")).state, "failed");
      assert.equal((await store.all("SELECT * FROM api_writes WHERE accepted=1")).length, 0);
      const usage = await store.all(`SELECT "end" AS until FROM usage`);
      assert.equal(usage.length, 1);
      assert(usage[0].until <= now());
      assert.deepEqual((await report()).alerts, {});
    } finally { await replacement.close(); }
  });
