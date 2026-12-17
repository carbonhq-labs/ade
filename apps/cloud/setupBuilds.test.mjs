import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildSchema, setupBuilds } from "./setupBuilds.mjs";
import { now, open } from "./store.mjs";

async function fixture(t) {
  const store = open(":memory:");
  t.after(() => store.close());
  await store.exec(`CREATE TABLE "user"(id TEXT PRIMARY KEY); INSERT INTO "user" VALUES('owner'),('member');`);
  await store.initialize();
  await store.exec(buildSchema);
  const w = await store.create("Team", "owner");
  const other = await store.create("Other", "owner");
  await store.run("UPDATE workspaces SET plan='plus',expires=?", now() + 86400);
  await store.run("INSERT INTO members VALUES(?,'member')", w.id);
  for (const project of ["app", "api", "cli", "other"]) {
    await store.run("INSERT INTO projects VALUES(?,?,'owner','','workspace')", project, project === "other" ? other.id : w.id);
  }
  const removed = [];
  const driver = { savedSnapshots: true, async removeSnapshot(name) { removed.push(name); } };
  const builds = setupBuilds(store, driver, { heads: async () => ({}) }, true);
  const fleet = {
    recipe: async () => ({ version: 1, snapshots: true, fingerprint: "setup", repositories: [] }),
    prepare: t.mock.fn(async () => {}),
  };
  const start = (project, options = {}, uid = "owner") => builds.start(project === "other" ? other : w, uid, {
    project, mode: "activate", version: 1, harness: "claude_code", size: "small", requestId: randomUUID(), ...options,
  }, fleet);
  const read = id => store.one("SELECT * FROM project_builds WHERE id=?", id);
  async function finish(...args) {
    const { id } = await start(...args);
    await builds.close();
    return read(id);
  }
  return { store, w, builds, fleet, start, finish, read, removed };
}

const full = { status: 402, message: /saved snapshot limit/ };

test("concurrent activations reserve the last workspace slot once, including across members and retries", async t => {
  const { store, builds, fleet, start, finish, read } = await fixture(t);
  assert.equal((await finish("app")).state, "active");
  assert.equal((await finish("app", {}, "member")).state, "active");
  const gate = Promise.withResolvers();
  fleet.prepare.mock.mockImplementation(() => gate.promise);
  const requestId = randomUUID();
  const attempts = ["api", "cli"].map(project => start(project, { requestId }));
  const results = await Promise.allSettled(attempts);
  const winner = results.findIndex(r => r.status === "fulfilled");
  const loser = 1 - winner;
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  await assert.rejects(attempts[loser], full);
  const { id } = await attempts[winner];
  const pending = await read(id);
  assert.equal(pending.state, "building");
  assert.deepEqual({ ...await start(pending.project, { requestId }) }, { id });
  gate.resolve();
  await builds.close();
  assert.equal((await read(id)).state, "active");
  assert.deepEqual({ ...await start(pending.project, { requestId }) }, { id });
  assert.equal(fleet.prepare.mock.callCount(), 6);
  assert.equal((await store.all("SELECT id FROM project_builds")).length, 3);
  assert.equal((await finish("other")).state, "active");
});

test("a replacement shares only its own slot; failed, retired and test builds do not consume slots", async t => {
  const { store, builds, fleet, start, finish, read, removed } = await fixture(t);
  const first = await finish("app");
  await finish("app", { size: "large" });
  fleet.prepare.mock.mockImplementationOnce(async () => { throw new Error("Bake failed"); });
  assert.equal((await finish("cli")).state, "failed");
  const gate = Promise.withResolvers();
  fleet.prepare.mock.mockImplementationOnce(() => gate.promise);
  const trial = await start("api", { mode: "test" });
  const third = await start("app", { harness: "codex" });
  gate.resolve();
  await builds.close();
  assert.equal((await read(trial.id)).state, "verified");
  assert.equal((await read(third.id)).state, "active");
  await assert.rejects(start("app", { size: "default" }), full);
  await assert.rejects(start("app", { harness: "grok" }), full);
  await assert.rejects(start("app", {}, "member"), full);
  assert.equal((await finish("cli", { mode: "test" })).state, "verified");
  const replacement = await finish("app");
  assert.equal(replacement.state, "active");
  assert.equal((await read(first.id)).state, "stale");
  assert(removed.includes(first.snapshot));
  await assert.rejects(start("cli"), full);
  await store.atomic(() => builds.retire("id=?", replacement.id));
  assert.equal((await finish("cli")).state, "active");
});

test("a downgrade during verification cannot activate a snapshot beyond the new limit", async t => {
  const { store, w, fleet, finish } = await fixture(t);
  await store.run("UPDATE workspaces SET plan='pro' WHERE id=?", w.id);
  await finish("app");
  await finish("api");
  await finish("cli");
  fleet.prepare.mock.mockImplementation(async (_, config) => {
    if (config.build === "verify") await store.run("UPDATE workspaces SET plan='plus' WHERE id=?", w.id);
  });
  assert.equal((await finish("app", { size: "large" })).state, "failed");
  assert.equal((await store.all("SELECT id FROM project_builds WHERE state='active'")).length, 3);
});

test("a downgrade preserves existing slots and allows replacement but not expansion", async t => {
  const { store, w, finish, start } = await fixture(t);
  await store.run("UPDATE workspaces SET plan='pro' WHERE id=?", w.id);
  for (const project of ["app", "api", "cli"]) await finish(project);
  await finish("app", { size: "large" });
  await store.run("UPDATE workspaces SET plan='plus' WHERE id=?", w.id);
  await assert.rejects(start("api", { size: "default" }), full);
  assert.equal((await finish("app")).state, "active");
  assert.equal((await store.all("SELECT id FROM project_builds WHERE state='active'")).length, 4);
});
