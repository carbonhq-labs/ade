import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { sizes } from "./plans.mjs";
import { recipeSchema } from "./recipes.mjs";
import { reviewFixture } from "./reviewCheckout.test.mjs";
import { reviews } from "./reviews.mjs";
import { now, open, secret } from "./store.mjs";

const defect = { path: "src/file-34.js", line: 3, side: "RIGHT", severity: "high", confidence: "confirmed",
  category: "bug", body: "The multiplier charges ten times the amount. Use 100 cents per dollar." };

async function fixture(t, source) {
  const store = open(":memory:");
  t.after(() => store.close());
  await store.exec(`CREATE TABLE "user"(id TEXT PRIMARY KEY); INSERT INTO "user" VALUES('owner');`);
  await store.initialize();
  await store.exec(recipeSchema);
  const { id: workspace } = await store.create("Workspace", "owner");
  await store.run("UPDATE workspaces SET plan='plus',expires=?", now() + 86400);
  await store.run("INSERT INTO projects VALUES('app',?,'owner','owner/repo','private')", workspace);
  const w = await store.access(workspace, "owner");
  const versions = { github: "read-only", anthropic: "model" };
  const models = {
    versions: async () => versions,
    read: async (_, provider, version) => !version || versions[provider] === version ? "fixture" : null,
  };
  const repo = { id: 52, full_name: "owner/repo", permissions: { pull: true, push: false } };
  const pr = { number: 7, state: "open", title: "Change", user: { login: "author" }, labels: [],
    base: { ref: "main", sha: source?.spec.baseSha ?? "b".repeat(40), repo: { id: repo.id } },
    head: { sha: source?.spec.sha ?? "a".repeat(40), repo: { full_name: "fork/repo" } } };
  const files = source?.spec.files ?? [{ filename: defect.path, status: "modified" }];
  const f = { workspace, store, versions, repo, pr, queued: [], starts: [], stopped: [], prompts: [], requests: [] };
  async function github(url, options) {
    f.requests.push(options.method);
    assert.equal(options.method, "GET");
    assert.equal(options.body, undefined);
    assert.equal(options.redirect, "error");
    const path = new URL(url).pathname;
    if (path === "/repos/owner/repo") return Response.json(repo);
    if (path === "/repos/owner/repo/pulls") return Response.json([pr]);
    if (path === "/repos/owner/repo/pulls/7") return Response.json({ ...pr, changed_files: files.length });
    if (path === "/repos/owner/repo/pulls/7/files") return Response.json(files);
    assert.fail(path);
  }
  const messages = [];
  function respond(prompt) {
    f.prompts.push(prompt);
    const findings = prompt.includes("return amount * 1000;") ? [defect] : [];
    messages.push({ role: "user", text: prompt }, { role: "assistant", text: JSON.stringify({ findings }) });
  }
  const fleet = {
    async review(w, user, data) {
      f.starts.push(data.reviewSource);
      const id = "machine-" + f.starts.length;
      await data.linkMachine(id);
      respond(source ? await source.prepare({ ...data, kind: "review", config: {
        checkpoint: async () => {}, repositories: [{ repo: "owner/repo", scripts: { initialize: "exit 1" } }],
      } }) : await data.reviewPrompt({ ...data.reviewSource, mergeBase: "c".repeat(40), rules: "",
        files: [{ path: defect.path, patch: "@@ -2 +2,2 @@\n-  return amount * 100;\n+  if (amount < 0) return 0;\n+  return amount * 1000;\n" }] }));
      return { id };
    },
    async reviewTurn(w, user, id, prompt) {
      if (prompt) respond(prompt);
      return { lastTurn: "success", messages };
    },
    async discardReview(id) { f.stopped.push(id); },
  };
  const catalog = { compute: true, checkoutReviews: true, privateWorkflows: true, local: false,
    agents: { claude_code: ["anthropic"] }, sizes };
  const reviewer = reviews(store, fleet, models, catalog, github, secret(), { enqueue: job => f.queued.push(job) });
  const settings = data => reviewer.dispatch(w, "owner", { project: "app", ...data });
  const enable = extra => settings({ enabled: true, mode: "manual", expectedSetup: 0, cap: 5,
    harness: "claude_code", provider: "anthropic", consent: { size: "small", weight: 1, github: "read-only", model: "model" }, ...extra });
  return Object.assign(f, { reviewer, settings, enable });
}

test("a hosted scan queues the exact fork head and saves findings privately with read-only access", async t => {
  const source = await reviewFixture(t);
  const f = await fixture(t, source);
  await f.enable({ mode: "always" });
  await f.reviewer.provision();
  const { history: [round] } = await f.settings();
  assert.equal(round.state, "Queued");
  assert.deepEqual(f.queued, [{ workspace: f.workspace, member: "owner", project: "app", id: round.id }]);
  assert.equal(f.starts.length, 0);
  const [job] = f.queued;
  await Promise.all([f.reviewer.runQueued(job), f.reviewer.runQueued(job)]);
  await f.reviewer.expireQueued(job);
  assert.equal(f.starts.length, 1);
  assert.partialDeepStrictEqual(f.starts[0], source.spec);
  assert.match(f.prompts[0], /Trusted nested rules/);
  for (let i = 0; i < 16; i++) await f.reviewer.complete();
  const { history: [finished], findings } = await f.settings();
  assert.equal(finished.state, "Completed");
  assert.equal(finished.url, null);
  assert.equal(finished.coverage.mergeBase, source.mergeBase);
  assert.equal(finished.coverage.reviewed, 34);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].posted, false);
  assert.equal(findings[0].body, defect.body);
  assert.equal((await f.store.one("SELECT work FROM review_rounds")).work, null);
  assert(!(await f.store.one("SELECT data FROM review_findings")).data.includes(defect.body));
  const triaged = await f.settings({ finding: findings[0].id, status: "resolved" });
  assert.equal(triaged.findings[0].status, "resolved");
  assert.deepEqual(f.stopped, ["machine-1"]);
  assert(f.requests.every(method => method === "GET"));
});

test("a full review queue cannot block another workspace or automatic scans", async t => {
  const f = await fixture(t);
  await f.enable({ mode: "always" });
  const { id: workspace } = await f.store.create("Next", "owner");
  await f.store.run("INSERT INTO projects VALUES('busy',?,'owner','owner/busy','private')", workspace);
  for (let i = 0; i < 11; i++) {
    await f.store.run(`INSERT INTO review_rounds(id,project,version,pr,sha,started,state)
      VALUES(?,?,'v',?,'sha',?,'Queued')`, "round-" + i, i < 10 ? "busy" : "app", 20 + i, i);
  }
  const push = f.queued.push.bind(f.queued);
  f.queued.push = job => {
    if (job.id === "round-0") throw new Error("Queue full");
    return push(job);
  };
  await f.reviewer.provision();
  assert(f.queued.some(job => job.id === "round-9"));
  assert(await f.store.one("SELECT 1 FROM review_rounds WHERE pr=7"));
  await f.reviewer.provision();
  assert(f.queued.some(job => job.id === "round-10"));
});

test("manual dispatch redelivery uses the same round and terminal failure cancels only its queued identity", async t => {
  const f = await fixture(t);
  await f.enable();
  const request = { run: 7, requestId: randomUUID() };
  await f.settings(request);
  await f.settings(request);
  await f.reviewer.provision();
  await f.reviewer.provision();
  const [job] = f.queued;
  assert.deepEqual(f.queued, [job, job]);
  for (const field of ["workspace", "member", "project", "id"]) {
    await f.reviewer.runQueued({ ...job, [field]: "other" });
    await f.reviewer.expireQueued({ ...job, [field]: "other" });
  }
  assert.equal((await f.settings()).history[0].state, "Queued");
  await f.reviewer.expireQueued(job);
  await f.reviewer.runQueued(job);
  const { history } = await f.settings(request);
  assert.equal(history.length, 1);
  assert.equal(history[0].state, "Cancelled");
  assert.equal(f.starts.length, 0);
});

test("private settings reject publication, missing consent and projects outside the connected repository", async t => {
  const f = await fixture(t);
  await assert.rejects(f.enable({ publish: true }), /cannot publish/);
  await assert.rejects(f.enable({ consent: undefined }), /rate/);
  await assert.rejects(f.enable({ mode: undefined }), /mode/);
  f.repo.full_name = "other/repo";
  await assert.rejects(f.enable(), { status: 403 });
  await f.store.run("UPDATE projects SET audience='workspace'");
  await assert.rejects(f.settings(), { status: 403 });
});

test("a base push while the model works discards the result and releases the review machine", async t => {
  const f = await fixture(t);
  await f.enable();
  await f.settings({ run: 7, requestId: randomUUID() });
  await f.reviewer.provision();
  await f.reviewer.runQueued(f.queued[0]);
  f.pr.base.sha = "e".repeat(40);
  await f.reviewer.complete();
  const { history, findings } = await f.settings();
  assert.equal(history[0].state, "Superseded");
  assert.deepEqual(findings, []);
  assert.deepEqual(f.stopped, ["machine-1"]);
});

for (const change of ["settings", "repository", "model", "head", "plan"]) {
  test(`the worker rechecks the ${change} before launching a queued round`, async t => {
    const f = await fixture(t);
    await f.enable();
    await f.settings({ run: 7, requestId: randomUUID() });
    await f.reviewer.provision();
    if (change === "settings") await f.settings({ enabled: false });
    if (change === "repository") f.repo.id++;
    if (change === "model") f.versions.anthropic = "new";
    if (change === "head") f.pr.head.sha = "d".repeat(40);
    if (change === "plan") await f.store.run("UPDATE workspaces SET expires=0");
    await f.reviewer.runQueued(f.queued[0]);
    assert.equal(f.starts.length, 0);
    assert.equal((await f.settings()).history[0].state, change === "head" ? "Superseded" : "Cancelled");
  });
}

test("recovery retires an interrupted send without launching or resending it", async t => {
  const f = await fixture(t);
  await f.enable({ mode: "once" });
  await f.reviewer.provision();
  await f.reviewer.runQueued(f.queued[0]);
  assert.equal((await f.settings()).history[0].state, "Reviewing");
  await f.store.run("UPDATE review_rounds SET state='Sending'");
  await f.reviewer.recover();
  await f.store.run("UPDATE review_settings SET due=0");
  await f.reviewer.tick();
  await f.reviewer.runQueued(f.queued[0]);
  assert.equal((await f.settings()).history[0].state, "Interrupted");
  assert.equal(f.queued.length, 1);
  assert.equal(f.prompts.length, 1);
  assert.deepEqual(f.stopped, ["machine-1"]);
});
