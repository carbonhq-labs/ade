import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import pg from "pg";
import { service } from "./service.mjs";
import { fixturePolar } from "./fixture-polar.mjs";
import { secret } from "./store.mjs";
import { captureChanges } from "./taskChanges.mjs";
import { Refusal } from "./plans.mjs";

async function fixture(t, mode = {}) {
  const home = await mkdtemp(tmpdir() + "/carbon-pr-");
  let app, url, drop;
  t.after(async () => {
    await app?.close();
    await drop?.();
    await rm(home, { recursive: true, force: true });
  });
  const cwd = home + "/project";
  execFileSync("git", ["init", "-q", "-b", "main", cwd]);
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const edit = value => writeFile(cwd + "/sum.js", `module.exports = ${value};\n`);
  await edit("0");
  await writeFile(cwd + "/check.js", `require("node:assert/strict").equal(require("./sum"), 3);\n`);
  git("add", ".");
  git("commit", "-qm", "Initial files");
  const baseSha = git("rev-parse", "HEAD");
  const repo = "team/example";
  const state = { pushes: [], opens: 0, prompts: [], tests: 0, replies: [], merges: [], resumes: 0 };
  const pr = { base: "main", checks: [], feedback: [], reviews: [], state: "open", conflict: false, mergeable: true,
    url: "https://github.com/team/example/pull/7" };
  const token = secret();
  const webhookSecret = secret();
  const driver = {
    ...mode, requiresModel: true,
    async start(m, repository, deadline, key, save) {
      assert.equal(repository, repo);
      await save(m.id);
      if (m.session) state.resumes++;
      else await m.onCheckout?.({ base: m.branch, baseSha });
      return "fixture";
    },
    async changes(m, sha) {
      return captureChanges(async (...args) => {
        const cmd = args.slice(args.indexOf("--") + 1);
        return JSON.stringify({ stdout: execFileSync(cmd[0], cmd.slice(1), {
          env: { HOME: home, PATH: process.env.PATH }, encoding: "utf8",
        }) });
      }, m.id, sha);
    },
    async testTask(m, command) {
      state.tests++;
      assert.equal(command, "node check.js");
      if (state.failTests) return false;
      execFileSync(process.execPath, ["check.js"], { cwd });
      return true;
    },
    async chat(m, prompt) {
      if (prompt) {
        state.prompts.push(prompt);
        await edit("1 + 2");
      }
      const last = state.prompts.at(-1);
      const id = last?.match(/\[Automation run (.+)\]$/)?.[1];
      return { working: false, outcomes: id ? { [id]: "success" } : {},
        messages: last ? [{ role: "user", text: last }] : [] };
    },
    async stop() {},
  };
  const publisher = async ({ repo: target, key, guard }) => {
    assert.equal(target, repo);
    assert.equal(key, token);
    return {
      login: "owner", author: "publisher[bot]", repoId: "42",
      ref: async branch => branch === "main" ? baseSha : pr.head ?? null,
      async verifyBase(sha, files) {
        assert.equal(sha, baseSha);
        for (const f of files) assert.equal(Buffer.from(f.original, "base64").toString().trim(), git("show", sha + ":" + f.path));
      },
      async createBranch(branch, sha) {
        await guard();
        assert.equal(sha, baseSha);
        assert.match(branch, /^carbon\/task-/);
        pr.head = sha;
        pr.branch = branch;
      },
      async commit(branch, expected, title, files) {
        await state.beforeWrite?.();
        await guard();
        assert.equal(branch, pr.branch);
        assert.equal(expected, pr.head);
        state.pushes.push({ expected, title, files });
        pr.head = String(state.pushes.length).repeat(40);
        if (state.loseResponse) throw new Error("Connection lost");
        return pr.head;
      },
      async matches(sha, parent, title, edits) {
        const previous = state.pushes.at(-1);
        return sha === pr.head && parent === previous.expected && title === previous.title &&
          JSON.stringify(previous.files) === JSON.stringify(edits);
      },
      async find() { return state.opens ? 7 : null; },
      async open(branch, base, title, draft, sha) {
        await guard();
        assert.equal(sha, pr.head);
        assert.equal(base, pr.base);
        state.opens++;
        pr.draft = draft;
        if (state.loseOpen) throw new Error("Response lost");
        return 7;
      },
      async status(n) {
        assert.equal(n, 7);
        if (state.unavailable) throw new Refusal(503, "Temporary outage");
        return structuredClone(pr);
      },
      async reply(n, id, body, sha) { await guard(); state.replies.push({ n, id, body, sha }); },
      async merge(n, sha) { await guard(); state.merges.push(sha); pr.state = "merged"; },
    };
  };
  let databaseUrl;
  const host = process.env.CARBON_TEST_PG_SOCKET;
  if (host) {
    assert(host.startsWith("/"));
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const name = "delivery_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + name);
    databaseUrl = "postgres:///" + name + "?host=" + encodeURIComponent(host);
    drop = async () => { await admin.query("DROP DATABASE " + name); await admin.end(); };
  }
  const config = { url: "http://127.0.0.1:4719", file: home + "/service.sqlite", databaseUrl, origins: ["tauri://localhost"],
    authSecret: secret(), polar: fixturePolar(""), driver, publisher, webhookSecret };
  async function restart() {
    await app?.close();
    app = await service(config);
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    url = "http://127.0.0.1:" + app.server.address().port;
  }
  await restart();
  const post = (path, body, headers) => fetch(url + "/" + path, { method: "POST", body: JSON.stringify(body),
    headers: { origin: "tauri://localhost", "content-type": "application/json", ...headers } });
  async function account() {
    const res = await post("api/auth/sign-up/email", { name: "Tester", email: secret() + "@example.test", password: secret() });
    assert.equal(res.status, 200);
    const access = res.headers.get("set-auth-token");
    return async (path, body = {}, status = 200) => {
      const response = await post(path, body, { authorization: "Bearer " + access });
      const result = await response.json();
      assert.equal(response.status, status, path + ": " + (result.message ?? response.status));
      return result;
    };
  }
  const owner = await account();
  const { id: workspace } = await owner("workspace", { name: "Test" });
  const checkout = await owner("checkout", { workspace, plan: "plus" });
  assert.equal((await fetch(url + checkout.url, { method: "POST" })).status, 200);
  await owner("connect", { provider: "github", key: token });
  await owner("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
  const { id: project } = await owner("project", { workspace, repo });
  const { id } = await owner("create", { workspace, kind: "task", name: "Fix sum", size: "small", project, branch: "main" });
  const call = (action, body, status) => owner(action, { workspace, id, ...body }, status);
  async function publish(options = {}) {
    const { change, head } = await call("deliveryDiff");
    return call("deliveryPublish", { digest: change.digest, head, draft: false, title: "Fix sum", ...options });
  }
  async function tick() {
    await app.store.run("UPDATE task_delivery SET due=0 WHERE machine=?", id);
    await app.delivery.tick();
  }
  function event(receipt, valid = true) {
    const body = { repository: { full_name: repo }, check_run: { head_sha: pr.head } };
    const digest = createHmac("sha256", valid ? webhookSecret : secret()).update(JSON.stringify(body)).digest("hex");
    return post("github/events", body, { "x-github-delivery": receipt, "x-hub-signature-256": "sha256=" + digest });
  }
  return { owner, account, workspace, id, project, call, pr, state, edit, publish, restart, tick, event, app: () => app };
}

test("a private task publishes exactly the reviewed diff, updates one PR, replies and merges only the approved SHA", async t => {
  const f = await fixture(t);
  const { call, pr, state, edit } = f;
  await edit("2");
  const { change, head } = await call("deliveryDiff");
  assert.match(change.diff, /[+]module.exports = 2;/);
  await edit("3");
  await call("deliveryPublish", { head, title: "Fix", digest: change.digest, draft: false }, 409);
  assert.equal(state.pushes.length, 0);
  const first = await f.publish({ draft: true });
  assert(first.draft);
  await call("deliveryMerge", { head: first.head, confirm: true }, 409);
  await edit("0");
  const diff = await call("deliveryDiff");
  assert.match(diff.change.diff, /-module.exports = 3;/);
  await edit("1 + 2");
  const updated = await f.publish();
  assert.equal(state.opens, 1);
  assert.equal(state.pushes.length, 2);
  assert.equal(state.pushes[1].expected, first.head);
  pr.reviews.push({ author: "Reviewer", state: "COMMENTED", body: "Why?", comment: 44 });
  await call("deliveryReply", { head: updated.head, comment: 44, body: "Fixed." });
  assert.deepEqual(state.replies, [{ n: 7, id: 44, body: "Fixed.", sha: updated.head }]);
  pr.draft = false;
  pr.checks = [{ name: "CI", state: "failure" }];
  await call("deliveryMerge", { head: updated.head, confirm: true }, 409);
  pr.checks[0].state = "success";
  await call("deliveryMerge", { head: first.head, confirm: true }, 409);
  await call("deliveryMerge", { head: updated.head }, 409);
  assert.deepEqual(state.merges, []);
  assert.equal((await call("deliveryMerge", { head: updated.head, confirm: true })).state, "merged");
  assert.deepEqual(state.merges, [updated.head]);
  assert.deepEqual((await f.owner("overview")).workspaces[0].machines[0].pull, { number: 7, status: "Merged" });
});

test("signed duplicate CI events wake one task and a restart recovers the tested follow-up without sending twice", async t => {
  const f = await fixture(t);
  await f.edit("2");
  await f.publish({ auto: true, testCommand: "node check.js" });
  f.pr.feedback = [{ id: "failed/1", text: "Fix the failing sum test." }];
  const receipt = randomUUID();
  assert.equal((await f.event(receipt, false)).status, 401);
  assert.equal((await f.event(receipt)).status, 200);
  assert.equal((await f.event(receipt)).status, 200);
  assert.equal(Number((await f.app().store.one("SELECT count(*) AS n FROM github_receipts")).n), 1);
  await f.app().delivery.tick();
  assert.equal(f.state.prompts.length, 1);
  await f.restart();
  await f.tick();
  await f.tick();
  assert.equal(f.state.prompts.length, 1);
  assert.equal(f.state.resumes, 1);
  assert.equal(f.state.tests, 1);
  assert.equal(f.state.pushes.length, 2);
  assert.equal(f.state.opens, 1);
  assert.match((await f.call("deliveryStatus")).activity.join(" "), /tests passed/);
  f.pr.feedback.push({ id: "failed/2", text: "Please adjust this." });
  await f.tick();
  await f.tick();
  f.pr.feedback.push({ id: "failed/3", text: "Another failure." });
  await f.tick();
  assert.equal(f.state.prompts.length, 2);
  assert.equal((await f.call("deliveryStatus")).auto, false);
});

test("a dropped commit response recovers the matching commit without pushing again", async t => {
  const f = await fixture(t);
  f.state.loseResponse = true;
  await f.edit("3");
  const { change, head } = await f.call("deliveryDiff");
  await f.call("deliveryPublish", { digest: change.digest, head, title: "Fix sum", draft: true }, 502);
  await f.restart();
  await f.tick();
  assert.equal((await f.call("deliveryStatus")).number, 7);
  assert.equal(f.state.pushes.length, 1);
  assert.equal(f.state.opens, 1);
});

test("teammates cannot borrow publication rights and disconnection between review and write blocks the commit", async t => {
  const f = await fixture(t);
  const member = await f.account();
  const { workspace, project, id } = f;
  await member("join", await f.owner("invite", { workspace }));
  await f.owner("share", { workspace, id: project, audience: "workspace", users: [] });
  await member("deliveryDiff", { workspace, id }, 403);
  await f.edit("3");
  const { change, head } = await f.call("deliveryDiff");
  f.state.beforeWrite = () => f.owner("disconnect", { provider: "github" });
  await f.call("deliveryPublish", { head, digest: change.digest, draft: false, title: "Fix" }, 409);
  assert.equal(f.state.pushes.length, 0);
  await f.tick();
  assert.equal(f.state.opens, 0);
});

test("a hold cancels automation; a changed PR head blocks every follow-up write", async t => {
  const f = await fixture(t);
  await f.edit("2");
  const { head } = await f.publish({ auto: true, testCommand: "node check.js" });
  f.pr.feedback = [{ id: "review", text: "Fix the failing test." }];
  await f.call("deliveryHold", { hold: true });
  await f.tick();
  assert.equal(f.state.prompts.length, 0);
  assert.equal((await f.call("deliveryHold", { hold: false })).auto, false);
  f.pr.head = "a".repeat(40);
  assert.equal((await f.call("deliveryStatus")).state, "stale");
  await f.call("deliveryMerge", { head, confirm: true }, 409);
  await f.call("deliveryDiff", {}, 409);
  assert.equal(f.state.pushes.length, 1);
});

test("a failed automatic test stops publishing, and closure is reconciled without a webhook", async t => {
  const f = await fixture(t);
  await f.edit("2");
  await f.publish({ auto: true, testCommand: "node check.js" });
  f.state.failTests = true;
  f.pr.feedback = [{ id: "check", text: "Fail" }];
  await f.tick();
  await f.tick();
  assert.equal(f.state.pushes.length, 1);
  assert.equal((await f.call("deliveryStatus")).auto, false);
  f.pr.state = "closed";
  await f.tick();
  assert.equal((await f.call("deliveryStatus")).state, "closed");
});

test("a conflict wakes the task for human review without spending minutes or republishing", async t => {
  const f = await fixture(t);
  await f.edit("3");
  await f.publish({ auto: true, testCommand: "node check.js" });
  await f.call("stop");
  f.pr.conflict = true;
  f.pr.feedback = [{ id: "conflict", text: "Resolve the conflict." }];
  await f.tick();
  assert.deepEqual((await f.owner("overview")).workspaces[0].machines[0].pull, { number: 7, status: "Needs attention" });
  assert.equal(f.state.resumes, 0);
  assert.equal(f.state.pushes.length, 1);
  assert.equal((await f.call("deliveryStatus")).auto, false);
});

test("sharing suspends a private task's publishing grant and hides the link from other members", async t => {
  const f = await fixture(t);
  const member = await f.account();
  const { workspace, project, id } = f;
  await member("join", await f.owner("invite", { workspace }));
  await f.edit("3");
  await f.publish({ auto: true, testCommand: "node check.js" });
  await f.owner("share", { workspace, id: project, audience: "workspace", users: [] });
  await f.call("share", { audience: "workspace", users: [] });
  await member("deliveryStatus", { workspace, id }, 403);
  assert.equal((await member("overview")).workspaces[0].machines[0].pull, undefined);
  await f.call("share", { audience: "private", users: [] });
  assert.equal((await f.call("deliveryStatus")).hold, true);
  assert.equal((await f.call("deliveryHold", { hold: false })).auto, false);
});

test("simulated service never exposes publishing", async t => {
  const f = await fixture(t, { simulated: true });
  assert.equal((await f.owner("overview")).publishing, false);
  await f.call("deliveryDiff", {}, 403);
});

test("an accepted PR survives a lost response, hold and manual resume with no more writes", async t => {
  const f = await fixture(t);
  await f.edit("3");
  const { change, head } = await f.call("deliveryDiff");
  f.state.loseOpen = true;
  await f.call("deliveryPublish", { digest: change.digest, head, title: "Fix sum", draft: true, auto: true, testCommand: "node check.js" }, 502);
  await f.call("deliveryHold", { hold: true });
  await f.restart();
  await f.tick();
  const restored = await f.call("deliveryHold", { hold: false });
  assert.equal(restored.number, 7);
  assert.equal(restored.auto, false);
  assert.equal(f.state.opens, 1);
  assert.equal(f.state.pushes.length, 1);
});

test("holding after a lost push preserves the branch but requires fresh approval to open a PR", async t => {
  const f = await fixture(t);
  await f.edit("3");
  const { change, head } = await f.call("deliveryDiff");
  f.state.loseResponse = true;
  await f.call("deliveryPublish", { digest: change.digest, head, title: "Fix sum", draft: true }, 502);
  await f.call("deliveryHold", { hold: true });
  await f.call("deliveryHold", { hold: false });
  const retry = await f.call("deliveryDiff");
  assert.equal(retry.head, f.pr.head);
  assert.equal(retry.change.openOnly, true);
  assert.match(retry.change.diff, /\+module.exports = 3;/);
  await f.call("deliveryPublish", { digest: change.digest, head: retry.head, title: "Fix sum", draft: true }, 409);
  assert.equal(f.state.opens, 0);
  assert.equal((await f.publish()).number, 7);
  assert.equal(f.state.pushes.length, 1);
});

test("temporary status failures retain the PR, back off and preserve automatic follow-up", async t => {
  const f = await fixture(t);
  await f.edit("2");
  const { change, head } = await f.call("deliveryDiff");
  f.state.unavailable = true;
  await f.call("deliveryPublish", { digest: change.digest, head, title: "Fix sum", draft: true, auto: true, testCommand: "node check.js" }, 503);
  await f.tick();
  await f.tick();
  const row = await f.app().store.one("SELECT pr,held,due FROM task_delivery WHERE machine=?", f.id);
  assert.equal(row.pr, 7);
  assert.equal(row.held, 0);
  assert(row.due > Date.now() / 1000 + 45);
  f.state.unavailable = false;
  f.pr.feedback = [{ id: "ci", text: "Fix the failing test" }];
  await f.tick();
  assert.equal(f.state.prompts.length, 1);
  assert.equal(f.state.opens, 1);
});

test("reopening restores manual delivery and deletion erases the saved payload", async t => {
  const f = await fixture(t);
  await f.edit("2");
  await f.publish({ auto: true, testCommand: "node check.js" });
  f.pr.state = "closed";
  await f.tick();
  f.pr.state = "open";
  const view = await f.call("deliveryStatus");
  assert.equal(view.state, "open");
  assert.equal(view.auto, false);
  const lookup = () => f.app().store.one("SELECT * FROM task_delivery WHERE machine=?", f.id);
  assert((await lookup()).due);
  await f.edit("3");
  assert.equal((await f.publish()).number, 7);
  await f.call("delete");
  assert.equal(await lookup(), undefined);
});
