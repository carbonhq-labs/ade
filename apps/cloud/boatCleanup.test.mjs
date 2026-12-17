import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { hostedFixture } from "./fixture-hosted.mjs";
import { cleanupBoatMachine } from "./splitWorker.mjs";
import { secret } from "./store.mjs";

async function fixture(t) {
  let code, session;
  const f = await hostedFixture({ mail: message => { code = message.code; }, delivery: {},
    createGuest: async () => ({
      async start(m) {
        const id = randomUUID();
        await m.beforeInitialSend(id);
        return id;
      },
      chat: m => ({ session: m.session, messages: [] }),
      pulse: () => ({ working: false }), taskSignals: () => ({ events: [], cursor: "idle" }), close() {},
    }) });
  t.after(f.close);
  const { store } = f.owner;
  async function post(path, body, status = 200, token = session) {
    const response = await fetch((path === "provision" ? f.setup : f.api) + "/" + path, {
      method: "POST", headers: { "content-type": "application/json", origin: "tauri://localhost",
        ...token && { authorization: "Bearer " + token } }, body: JSON.stringify(body) });
    if (path === "api/auth/sign-in/email") session = response.headers.get("set-auth-token");
    assert.equal(response.status, status, path);
    return response.json();
  }
  const login = { email: "owner@example.test", password: secret() };
  await post("onboarding/start", { email: login.email });
  await post("onboarding/finish", { ...login, code, name: "Owner" });
  await post("api/auth/sign-in/email", login);
  const { id: workspace } = await post("onboarding/workspace", { name: "Studio" });
  const { url } = await post("checkout", { workspace, plan: "plus" });
  assert.equal((await fetch(f.billing + new URL(url).pathname, { redirect: "manual" })).status, 303);
  const deliver = async event => assert.equal((await fetch(f.billing + "/polar", { method: "POST", ...event })).status, 204);
  await deliver(f.polar.pay(workspace));
  const { ticket } = await post("onboarding/setup", { workspace });
  const { id: project } = await post("provision", { repo: "studio/demo", github: secret(), anthropic: "sk-ant-api-" + secret() }, 200, ticket);
  const { versions } = await post("overview", {});
  async function create() {
    const requestId = randomUUID();
    await post("desktop/create", { workspace, project, size: "small", requestId, prompt: "Test cleanup",
      consent: { model: versions.anthropic, github: versions.github, weight: 1, branch: "main", setup: 0, copy: null } }, 202);
    await f.worker.drain();
    const receipt = await post("desktop/receipt", { workspace, project, requestId });
    assert.equal(receipt.status, 201);
    return receipt.taskId;
  }
  const machine = await create(), sibling = await create();
  const read = id => store.one("SELECT * FROM machines WHERE id=?", id);
  const { provider, creator } = await read(machine);
  const config = { ...f.workerConfig, approveCleanup: f.workerConfig.deployment };
  const teamId = randomUUID();
  const target = `${config.deployment} ${teamId} ${workspace} ${machine} ${provider}`;
  const request = { teamId, workspace, machine, provider, confirm: `DELETE ${target}`,
    verified: `CANCELLATION AND DELETION REQUEST FROM ${creator}` };
  const cleanup = (boat, patch, settings) => cleanupBoatMachine({ ...config, ...settings }, { ...request, ...patch }, boat);
  const cancel = async () => {
    f.polar.customers.get(workspace).active_subscriptions = [];
    await deliver(f.polar.signed(workspace));
    await post("desktop/read", { workspace, project, id: machine }, 402);
    await post("workflows/submit", { workspace, action: "taskResume", requestId: randomUUID(), data: { id: machine } }, 402);
    await post("workflows/submit", { workspace, action: "taskDelete", requestId: randomUUID(), data: { id: machine } }, 400);
    await f.worker.maintain();
    await f.worker.close();
    for (const id of [machine, sibling]) assert.equal((await read(id)).state, "stopped");
  };
  return { f, store, config, request, cleanup, read, cancel, sibling, reconcile: { confirm: `RECONCILE ${target}` } };
}

const options = { skip: !process.env.CARBON_TEST_PG_SOCKET };

test("only a confirmed operator can remove one stopped v7 disk after cancellation", options, async t => {
  const { f, store, config, request, cleanup, read, cancel, sibling } = await fixture(t);
  const { machine, provider, workspace, confirm, teamId, verified } = request;
  const unexpected = () => assert.fail("unexpected Boat command");
  await assert.rejects(cleanup(unexpected), /Shut the worker/);
  await f.worker.close();
  await assert.rejects(cleanup(unexpected), /subscription/);
  await f.restart();
  await cancel();
  const before = await read(sibling);
  const usage = await store.all("SELECT * FROM usage ORDER BY id");
  for (const settings of [{ role: "api" }, { approveCleanup: undefined }, { approveCleanup: "other" }, { delivery: false }]) {
    await assert.rejects(cleanup(unexpected, {}, settings), /Approve cleanup/);
  }
  await assert.rejects(cleanup(unexpected, {}, { workerSecret: secret() }), /configuration mismatch/);
  await assert.rejects(cleanup(unexpected, {}, { databaseUrl: f.db("api") }), /role mismatch/);
  await assert.rejects(cleanup(unexpected, { verified: undefined }), /owner's request/);
  await assert.rejects(cleanup(unexpected, { verified: `CANCELLATION AND DELETION REQUEST FROM ${randomUUID()}` }), /owner's request/);
  await assert.rejects(cleanup(unexpected, { teamId: undefined }), /Approve cleanup/);
  await assert.rejects(cleanup(async (...args) => {
    assert.deepEqual(args, ["limits", "--all", "--json"]);
    return JSON.stringify({ teamId: config.organizationId });
  }), /organization mismatch/);
  for (const patch of [{ confirm: undefined }, { confirm: confirm + " " }, { machine: sibling }, { workspace: randomUUID() }]) {
    await assert.rejects(cleanup(unexpected, patch), /Approve cleanup/);
  }
  await assert.rejects(cleanup(unexpected, { provider: before.provider, confirm: confirm.replace(provider, before.provider) }), /unique disk/);
  await store.run("UPDATE machines SET provider=? WHERE id=?", provider, sibling);
  await assert.rejects(cleanup(unexpected), /unique disk/);
  await store.run("UPDATE machines SET provider=? WHERE id=?", before.provider, sibling);
  const dir = await mkdtemp(join(tmpdir(), "boat-cleanup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const page = JSON.parse(await f.transport.boat("list", "--all", "--json"));
  const after = { ...page, sandboxes: page.sandboxes.filter(row => row.id !== provider) };
  await writeFile(join(dir, "boat"), `#!/bin/sh
set -eu
test -z "\${CARBON_WORKER_SECRET:-}"
echo "$*" >> "$HOME/commands"
case "$*" in
  "limits --all --json") echo '${JSON.stringify({ teamId, canStart: false })}' ;;
  "list --all --json") if test -f "$HOME/deleted"; then echo '${JSON.stringify(after)}'; else echo '${JSON.stringify(page)}'; fi ;;
  "delete ${provider} --yes") : > "$HOME/deleted" ;;
  *) exit 1 ;;
esac`, { mode: 0o700 });
  const [plus, pro, max] = config.polar.products;
  const env = { HOME: dir, PATH: dir, PGPORT: process.env.PGPORT, CARBON_SPLIT_PROFILE: "boat", CARBON_SPLIT_NAME: config.deployment,
    CARBON_SPLIT_URL: config.url, CARBON_SPLIT_DATABASE_URL: config.databaseUrl, CARBON_BOAT_DELIVERY: "1",
    CARBON_BOAT_POLAR_ORGANIZATION: config.organizationId, CARBON_BOAT_PREVIEW_DOMAIN: config.previewDomain,
    CARBON_BOAT_PROOF_PUBLIC_KEY: config.proofKeys.publicKey, CARBON_BOAT_PLUS_PRODUCT: plus, CARBON_BOAT_PRO_PRODUCT: pro,
    CARBON_BOAT_MAX_PRODUCT: max, CARBON_DISPATCH_SECRET: config.dispatchSecret, CARBON_WORKER_SECRET: config.workerSecret,
    CARBON_ENCRYPTION_SECRET: config.encryptionSecret, CARBON_BOAT_CLEANUP_APPROVE: config.deployment,
    CARBON_BOAT_CLEANUP_TEAM: teamId, CARBON_BOAT_CLEANUP_VERIFIED: verified,
    CARBON_BOAT_CLEANUP_WORKSPACE: workspace, CARBON_BOAT_CLEANUP_MACHINE: machine, CARBON_BOAT_CLEANUP_PROVIDER: provider };
  const cli = (patch, ...args) => spawnSync(process.execPath, ["split.mjs", "boat-cleanup", ...args], { env: { ...env, ...patch }, encoding: "utf8" });
  const preflight = spawnSync(process.execPath, ["split.mjs", "preflight", "boat-cleanup"], {
    env: Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("CARBON_BOAT_CLEANUP_"))), encoding: "utf8",
  });
  assert.equal(preflight.status, 0, preflight.stderr);
  assert.equal(JSON.parse(preflight.stdout).offline, true);
  assert.equal(cli({}).status, 1);
  assert.equal(cli({ CARBON_BOAT_CLEANUP_CONFIRM: confirm, CARBON_BOAT_APPROVE: config.deployment }).status, 1);
  for (const arg of ["--dry-run", "preflight", "RECONCILE"]) {
    assert.equal(cli({ CARBON_BOAT_CLEANUP_CONFIRM: confirm }, arg).status, 1);
  }
  await assert.rejects(readFile(join(dir, "commands")), { code: "ENOENT" });
  const result = cli({ CARBON_BOAT_CLEANUP_CONFIRM: confirm });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(await readFile(join(dir, "commands"), "utf8"),
    ["list --all --json", "list --all --json", `delete ${provider} --yes`, "list --all --json"]
      .map(op => `limits --all --json\n${op}\n`).join(""));
  assert.deepEqual(await read(sibling), before);
  assert.deepEqual(await store.all("SELECT * FROM usage ORDER BY id"), usage);
  assert.deepEqual(await store.one("SELECT state,provider,session FROM machines WHERE id=?", machine),
    { state: "deleted", provider: null, session: null });
  for (const table of ["machine_leases", "machine_setup", "task_events"]) {
    assert(!await store.one(`SELECT 1 FROM ${table} WHERE machine=?`, machine));
    assert(await store.one(`SELECT 1 FROM ${table} WHERE machine=?`, sibling));
  }
  assert.equal((await store.one("SELECT plan FROM workspaces WHERE id=?", workspace)).plan, null);
  assert.equal((await store.one("SELECT owner FROM split_runtime")).owner, null);
  await assert.rejects(cleanup(unexpected), /unique disk/);
});

test("busy, unconfirmed or ambiguous cleanup never hands a deletion to the sweep; reconcile cannot delete", options, async t => {
  const { f, store, config, cleanup, request, read, cancel, sibling, reconcile } = await fixture(t);
  const { machine, provider, teamId } = request;
  await cancel();
  const before = await read(machine), keep = await read(sibling);
  const unexpected = () => assert.fail("unexpected Boat command");
  for (const state of ["starting", "running", "stopping", "deleting", "deleted"]) {
    await store.run("UPDATE machines SET state=? WHERE id=?", state, machine);
    await assert.rejects(cleanup(unexpected), /unique disk/);
  }
  await store.run("UPDATE machines SET state='stopped' WHERE id=?", machine);
  for (const state of ["queued", "claimed"]) {
    await store.run("UPDATE dispatch_jobs SET state=? WHERE task=?", state, machine);
    await assert.rejects(cleanup(unexpected), /Drain/);
  }
  await store.run("UPDATE dispatch_jobs SET state='succeeded' WHERE task=?", machine);
  await store.run("UPDATE api_writes SET accepted=0 WHERE machine=?", machine);
  await assert.rejects(cleanup(unexpected), /pending work/);
  await store.run("UPDATE api_writes SET accepted=1 WHERE machine=?", machine);
  await store.run("INSERT INTO pending_prompts VALUES('waiting',?,NULL,'uncertain','test',1,'task')", machine);
  await assert.rejects(cleanup(unexpected), /pending work/);
  await store.run("DELETE FROM pending_prompts WHERE machine=?", machine);
  await store.run("UPDATE machine_leases SET working=1 WHERE machine=?", machine);
  await assert.rejects(cleanup(unexpected), /pending work/);
  await store.run("UPDATE machine_leases SET working=0 WHERE machine=?", machine);
  const page = JSON.parse(await f.transport.boat("list", "--all", "--json"));
  const target = page.sandboxes.find(row => row.id === provider);
  const others = page.sandboxes.filter(row => row !== target);
  const inventory = (...rows) => async (...args) => {
    if (args[0] === "limits") return JSON.stringify({ teamId });
    assert.deepEqual(args, ["list", "--all", "--json"]);
    return JSON.stringify({ ...page, sandboxes: [...others, ...rows] });
  };
  for (const rows of [[], [{ ...target, state: "running" }], [{ ...target, access: "view" }],
    [{ ...target, labels: { carbon_cloud: machine } }], [target, { ...target, id: "bx_duplicate" }]]) {
    await assert.rejects(cleanup(inventory(...rows)), /allocation|confirm Boat stop/);
    assert.deepEqual(await read(machine), before);
  }
  await assert.rejects(cleanup(unexpected, reconcile), /No matching approved/);
  const earlyCrash = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { cleanupBoatMachine } from "./splitWorker.mjs";
    const { config, request } = JSON.parse(readFileSync(0, "utf8"));
    await cleanupBoatMachine(config, request, async op => {
      if (op === "limits") return JSON.stringify({ teamId: request.teamId });
      process.exit(op === "list" ? 75 : 1);
    });`], { input: JSON.stringify({ config, request }), env: { PGPORT: process.env.PGPORT }, timeout: 15000 });
  assert.equal(earlyCrash.status, 75);
  assert.deepEqual(await store.one("SELECT owner,expires FROM split_runtime"), { owner: null, expires: 0 });
  await assert.rejects(cleanup(unexpected, reconcile), /No matching approved/);
  let checks = 0;
  await assert.rejects(cleanup(async (...args) => {
    if (args[0] === "list" && ++checks === 2) await store.run("UPDATE split_runtime SET expires=0");
    return inventory(target)(...args);
  }), /lease lost/);
  assert.equal(checks, 2);
  let reads = 0;
  await assert.rejects(cleanup(async (...args) => {
    if (args[0] === "list") reads++;
    return inventory(reads === 2 ? { ...target, state: "running" } : target)(...args);
  }), /confirm Boat stop/);
  assert.equal(reads, 2);
  let deletes = 0;
  const pending = async (...args) => {
    if (args[0] !== "delete") return inventory(target)(...args);
    assert.deepEqual(args, ["delete", provider, "--yes"]);
    deletes++;
  };
  await assert.rejects(cleanup(pending), /cleanup still pending/);
  assert.deepEqual(await read(machine), before);
  assert.equal(deletes, 1);
  await assert.rejects(cleanup(inventory(target), reconcile), /still present/);
  await store.run("UPDATE machines SET session=? WHERE id=?", randomUUID(), machine);
  await assert.rejects(cleanup(unexpected, reconcile), /No matching approved/);
  await store.run("UPDATE machines SET session=? WHERE id=?", before.session, machine);
  await f.restart();
  await f.worker.close();
  assert.deepEqual(await read(machine), before);
  const crash = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import { readFileSync } from "node:fs";
    import { cleanupBoatMachine } from "./splitWorker.mjs";
    const { config, request, page } = JSON.parse(readFileSync(0, "utf8"));
    let deleted = false;
    await cleanupBoatMachine(config, request, async (op, id) => {
      if (op === "limits") return JSON.stringify({ teamId: request.teamId });
      if (op === "list" && deleted) process.exit(75);
      if (op === "list") return JSON.stringify(page);
      if (op === "delete" && id === request.provider) deleted = true;
      else process.exit(1);
    });`], { input: JSON.stringify({ config, request, page }), env: { PGPORT: process.env.PGPORT }, timeout: 15000 });
  assert.equal(crash.status, 75);
  assert.deepEqual(await read(machine), before);
  await assert.rejects(cleanup(unexpected, reconcile), /Shut the worker/);
  await store.run("UPDATE split_runtime SET expires=1");
  const fence = await store.one("SELECT owner,expires FROM split_runtime");
  await assert.rejects(cleanup(unexpected), /Shut the worker/);
  await assert.rejects(cleanup(async (...args) => {
    assert.equal(args[0], "limits");
    return JSON.stringify({ teamId: randomUUID() });
  }, reconcile), /organization mismatch/);
  assert.deepEqual(await store.one("SELECT owner,expires FROM split_runtime"), fence);
  await assert.rejects(cleanup(unexpected), /Shut the worker/);
  await cleanup(inventory(), reconcile);
  assert.deepEqual(await store.one("SELECT owner,expires FROM split_runtime"), { owner: null, expires: 0 });
  assert.equal((await read(machine)).state, "deleted");
  assert.deepEqual(await read(sibling), keep);
});
