import { test } from "node:test";
import assert from "node:assert/strict";
import { recipes, recipeSchema } from "./recipes.mjs";
import { reviews } from "./reviews.mjs";
import { now, open, secret } from "./store.mjs";
import { sizes } from "./plans.mjs";

async function fixture(t) {
  const store = open(":memory:");
  t.after(() => store.close());
  await store.exec(`CREATE TABLE "user"(id TEXT PRIMARY KEY); INSERT INTO "user" VALUES('owner');`);
  await store.initialize();
  await store.exec(recipeSchema);
  const w = await store.create("Workspace", "owner");
  await store.run("UPDATE workspaces SET plan='plus',expires=?", now() + 86400);
  await store.run("INSERT INTO projects VALUES('app',?,'owner','org/app','private')", w.id);
  const f = { starts: [], posted: [], stopped: [], reads: 0, done: false, sha: "a".repeat(40) };
  const models = { read: async () => "fixture" };
  const fleet = {
    async review(w, user, data) {
      f.starts.push(data.expectedSetup);
      const id = "machine-" + f.starts.length;
      await f.onStart?.();
      return { id };
    },
    async act() {
      f.reads++;
      return { working: !f.done, lastTurn: "success", messages: [{ role: "user" }, { role: "assistant", text: "Done" }] };
    },
    async finishTask(workspace, owner, id) { f.stopped.push(id); },
  };
  const github = async (url, options) => {
    if (url.endsWith("/branches/main")) return Response.json({ name: "main", commit: { sha: f.sha } });
    if (url.includes("/contents/")) return Response.json({ type: "file", encoding: "base64", content: "e30=", sha: f.sha });
    if (options.body) {
      f.posted.push(JSON.parse(options.body).commit_id);
      return Response.json({ html_url: "https://example.test" });
    }
    if (url.includes("/files?")) return Response.json([{ filename: "file", patch: "+change" }]);
    const pr = number => ({ number, state: "open", title: "Change", head: { sha: "head-" + number }, labels: [], user: { login: "author" } });
    if (url.includes("/pulls?")) return Response.json([pr(1), pr(2)]);
    if (url.includes("/pulls/")) return Response.json(pr(Number(url.split("/").pop())));
    return Response.json({ permissions: { push: true } });
  };
  const reviewer = reviews(store, fleet, models, { compute: true, agents: { claude_code: ["anthropic"] }, sizes }, github);
  const setup = recipes(store, models, secret(), github);
  const save = () => setup.dispatch(w, "owner", { project: "app", edit: "save", expected: 0, snapshots: false,
    repositories: [{ repo: "org/app", branch: "main", lazy: false, fromFile: true }] });
  const settings = data => reviewer.dispatch(w, "owner", { project: "app", ...data });
  const enable = expectedSetup => settings({ enabled: true, publish: true, cap: 5, harness: "claude_code", provider: "anthropic", expectedSetup });
  return Object.assign(f, { store, reviewer, setup, save, settings, enable });
}

test("completion publishes once while the next review is still starting", async t => {
  const f = await fixture(t);
  await f.enable();
  await f.reviewer.tick();
  assert.deepEqual(f.starts, [0]);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  f.onStart = () => { started.resolve(); return release.promise; };
  await f.store.run("UPDATE review_settings SET due=0");
  const launch = f.reviewer.tick();
  await started.promise;
  try {
    f.done = true;
    await Promise.all([f.reviewer.complete(), f.reviewer.complete()]);
    assert.equal(f.reads, 2);
    assert.deepEqual(f.posted, ["head-1"]);
    assert.deepEqual(f.stopped, ["machine-1"]);
    assert.equal((await f.settings()).history.find(job => job.pr === 1).state, "Published");
  } finally {
    release.resolve();
    await launch;
  }
});

test("repository sync pauses reviews until the owner accepts the changed setup", async t => {
  const f = await fixture(t);
  await f.save();
  await f.enable(1);
  f.sha = "b".repeat(40);
  await f.store.run("UPDATE recipe_sync SET due=0");
  await f.setup.tick();
  assert.equal((await f.settings()).enabled, false);
  await f.reviewer.tick();
  assert.deepEqual(f.starts, []);
  assert.match((await f.settings()).error, /setup changed/i);
  await assert.rejects(f.enable(1), /setup changed/i);
  await f.enable(2);
  await f.reviewer.tick();
  assert.deepEqual(f.starts, [2]);
});

test("legacy settings without a setup pin never grant permission for a new recipe", async t => {
  const f = await fixture(t);
  const { expectedSetup, ...legacy } = await f.enable();
  assert.equal(expectedSetup, 0);
  await f.store.run("UPDATE review_settings SET config=?", JSON.stringify(legacy));
  await f.save();
  await f.reviewer.tick();
  assert.deepEqual(f.starts, []);
  assert.equal((await f.settings()).enabled, false);
});
