import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { service } from "./service.mjs";
import { now, secret } from "./store.mjs";
import { sizes } from "./plans.mjs";
import { proxy } from "./proxy.mjs";
import { reviewFixture } from "./reviewCheckout.test.mjs";

const target = "src/file-34.js";
const defect = { path: target, line: 3, side: "RIGHT", severity: "high", confidence: "confirmed",
  category: "bug", body: "The multiplier of 1000 overcharges customers tenfold. Use 100 cents per dollar." };

async function setup(t, source) {
  let databaseUrl, drop;
  const host = process.env.CARBON_TEST_PG_SOCKET;
  if (host) {
    assert(host.startsWith("/"));
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const db = "review_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + db);
    databaseUrl = "postgres:///" + db + "?host=" + encodeURIComponent(host);
    drop = async () => {
      try { await admin.query("DROP DATABASE " + db); }
      finally { await admin.end(); }
    };
  }
  const files = source?.spec.files ?? [{ filename: target, status: "modified" }];
  const pr = { number: 7, title: "Update checkout", state: "open", user: { login: "author" }, labels: [],
    base: { ref: "main", sha: source?.spec.baseSha ?? "b".repeat(40) },
    head: { sha: source?.spec.sha ?? "a".repeat(40), repo: { full_name: "fork/web" } } };
  const f = { posts: [], pages: [], prompts: [], starts: [], removed: [], files, pr, sizes: structuredClone(sizes) };
  const chats = new Map();
  const reply = (m, text) => {
    f.prompts.push(text);
    const findings = text.includes("return amount * 1000;") ? [defect] : [];
    chats.get(m.id).push({ role: "user", text }, { role: "assistant", text: JSON.stringify({ findings }) });
  };
  const driver = {
    setup: true, reviewCheckout: true, requiresModel: true, sizes: f.sizes,
    async github(url, opts) {
      const { pathname, searchParams } = new URL(url);
      assert(pathname.startsWith("/repos/owner/repo"));
      if (opts.method === "POST") {
        assert.equal(pathname, "/repos/owner/repo/pulls/7/reviews");
        f.posts.push(JSON.parse(opts.body));
        if (f.lostResponse) throw new Error("Connection closed after posting");
        if (f.truncatedResponse) return new Response('{"html_url":', { status: 201 });
        return Response.json({ html_url: "https://github.com/owner/repo/pull/7" });
      }
      if (pathname.endsWith("/files")) {
        const page = Number(searchParams.get("page"));
        f.pages.push(page);
        return Response.json(files.slice((page - 1) * 100, page * 100));
      }
      if (pathname.endsWith("/pulls")) return Response.json([pr]);
      if (pathname.endsWith("/pulls/7")) {
        await f.onHead?.();
        return Response.json({ ...pr, changed_files: files.length });
      }
      return Response.json({ permissions: { push: true }, id: 52 });
    },
    async start(m, repo, deadline, key, save) {
      await save("bx_review");
      f.starts.push(m);
      const spec = m.reviewSource;
      const prompt = source ? await source.prepare(m) : await m.reviewPrompt({
        ...spec, mergeBase: "c".repeat(40), rules: "Check calculations.",
        files: spec.files.map(({ filename: path }) => path === target
          ? { path, patch: "@@ -2 +2,2 @@\n-  return amount * 100;\n+  if (amount < 0) return 0;\n+  return amount * 1000;\n" }
          : { path, reason: "Binary file" }),
      });
      await m.beforeInitialSend("session");
      chats.set(m.id, []);
      reply(m, prompt);
      return "session";
    },
    async chat(m, prompt) {
      if (prompt) reply(m, prompt);
      if (f.waiting) return { working: true, asks: [{ type: "questions_asked" }], messages: [] };
      return { working: false, lastTurn: "success", messages: chats.get(m.id) };
    },
    async stop(m, remove) { if (remove) f.removed.push(m.id); },
  };
  const app = await service({ url: "http://127.0.0.1:4719", origins: ["tauri://localhost"],
    file: ":memory:", databaseUrl, authSecret: secret(), driver, polar: {} });
  t.after(async () => { await app.close(); await drop?.(); });
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const { reviewer, store } = app;
  let workspace, project, token;
  async function call(action, data, status = 200) {
    const response = await fetch(`http://127.0.0.1:${app.server.address().port}/${action}`, {
      method: "POST", body: JSON.stringify({ workspace, project, ...data }),
      headers: { "content-type": "application/json", origin: "tauri://localhost", ...(token && { authorization: "Bearer " + token }) },
    });
    const result = await response.json();
    assert.equal(response.status, status, `${action}: ${response.status} ${result.message ?? ""}`);
    token ??= response.headers.get("set-auth-token");
    return result;
  }
  await call("api/auth/sign-up/email", { name: "Owner", email: "owner@example.test", password: secret() });
  workspace = (await call("workspace", { name: "Studio" })).id;
  await store.run("UPDATE workspaces SET plan='plus',period=?,expires=?", now(), now() + 86400);
  await call("connect", { provider: "github", key: secret() });
  await call("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
  project = (await call("project", { repo: "owner/repo" })).id;
  const { versions } = await call("overview");
  const consent = { size: "small", weight: 1, github: versions.github, model: versions.anthropic };
  const settings = (data, status) => call("reviewSettings", data, status);
  const enable = (mode = "always", extra = {}, status) => settings({ enabled: true, mode, harness: "claude_code",
    provider: "anthropic", cap: 5, publish: true, consent, instructions: "Check the monetary units.", ...extra }, status);
  const due = () => store.run("UPDATE review_settings SET due=0 WHERE project=?", project);
  const complete = async () => {
    for (let n = 0; n < 16; n++) {
      await reviewer.complete();
      if (!await store.one("SELECT 1 FROM review_rounds WHERE state='Reviewing'")) break;
    }
    return settings();
  };
  return Object.assign(f, { call, settings, enable, due, complete, reviewer, store, consent });
}

test("review inference does not offer CLI tools to any managed model provider", async t => {
  for (const [provider, route, model] of [
    ["anthropic", "messages", "claude-sonnet-4"], ["openai", "responses", "gpt-5"],
    ["xai", "responses", "grok"], ["mistral", "chat/completions", "devstral-latest"],
    ["vercel", "chat/completions", "openai/gpt-5.4-nano"],
  ]) {
    let sent;
    const relay = await proxy(() => secret(), now() + 60, async (_, request) => {
      sent = JSON.parse(request.body);
      return Response.json({});
    }, provider, null, secret(), true);
    t.after(() => relay.close());
    const result = await fetch(`http://127.0.0.1:${relay.port}/v1/${route}`, {
      method: "POST", headers: { authorization: `Bearer ${relay.token}` },
      body: JSON.stringify({ model, tools: [{ type: "function", name: "shell" }], tool_choice: "auto",
        functions: [{}], function_call: "auto", parallel_tool_calls: true, mcp_servers: [{}] }),
    });
    assert.equal(result.status, 200);
    assert.deepEqual(sent, route === "responses" ? { model, store: false } : { model });
  }
});

test("a hidden question releases the review machine even when the agent is working", async t => {
  const f = await setup(t);
  f.waiting = true;
  await f.enable();
  await f.reviewer.tick();
  await f.reviewer.complete();
  assert.equal((await f.settings()).history[0].state, "Failed");
  assert.equal(f.removed.length, 1);
  assert.equal(f.posts.length, 0);
});

test("a queued request that expired yesterday cannot start a machine today", async t => {
  const f = await setup(t);
  await f.enable("manual", { cap: 1 });
  await f.settings({ run: 7, requestId: randomUUID() });
  await f.store.run("UPDATE review_rounds SET started=?", now() - 86400);
  await f.reviewer.provision();
  assert.equal((await f.settings()).history[0].state, "Timed out");
  assert.equal(f.starts.length, 0);
  await f.settings({ run: 7, requestId: randomUUID() });
  await f.reviewer.provision();
  await f.complete();
  assert.equal(f.starts.length, 1);
  await f.settings({ run: 7, requestId: randomUUID() }, 409);
});

test("a changed rate or connection needs fresh consent before saving or starting", async t => {
  const f = await setup(t);
  await f.enable("always", { consent: { ...f.consent, weight: 4 } }, 409);
  await f.enable();
  f.sizes[0].available = false;
  await f.reviewer.tick();
  assert.equal(f.starts.length, 0);
  assert.equal((await f.settings()).enabled, false);
  f.sizes[0].available = true;
  await f.call("connect", { provider: "github", key: secret() });
  await f.enable("always", {}, 409);
  assert.equal((await f.settings()).enabled, false);
});

test("a superseded base can be reviewed again without a push on the head", async t => {
  const f = await setup(t);
  await f.enable();
  await f.reviewer.tick();
  f.pr.base.sha = "d".repeat(40);
  assert.equal((await f.complete()).history[0].state, "Superseded");
  await f.due();
  await f.reviewer.tick();
  await f.complete();
  assert.equal(f.posts.length, 1);
  await f.due();
  await f.reviewer.tick();
  assert.equal(f.starts.length, 2);
});

test("the final head check preserves resolved findings and honors new triage", async t => {
  const f = await setup(t);
  await f.enable();
  await f.reviewer.tick();
  const [first] = (await f.complete()).findings;
  await f.settings({ finding: first.id, status: "resolved" });
  f.pr.head.sha = "d".repeat(40);
  await f.due();
  await f.reviewer.tick();
  f.onHead = async () => {
    if (await f.store.one("SELECT 1 FROM review_rounds WHERE state='Publishing'")) f.pr.head.sha = "e".repeat(40);
  };
  const [unchanged] = (await f.complete()).findings;
  assert.equal(unchanged.sha, first.sha);
  assert.equal(unchanged.status, "resolved");
  await f.due();
  await f.reviewer.tick();
  f.onHead = async () => {
    if (await f.store.one("SELECT 1 FROM review_rounds WHERE state='Publishing'")) {
      await f.settings({ finding: first.id, status: "irrelevant" });
    }
  };
  await f.complete();
  assert.equal(f.posts.length, 2);
  assert.equal(f.posts[1].comments.length, 0);
});

test("unconfirmed inline comments stay withheld on the next push", async t => {
  const f = await setup(t);
  await f.enable();
  f.lostResponse = true;
  await f.reviewer.tick();
  const first = await f.complete();
  assert.equal(first.findings[0].unconfirmed, true);
  assert.equal(first.findings[0].posted, false);
  await f.reviewer.recover();
  f.lostResponse = false;
  f.pr.head.sha = "f".repeat(40);
  await f.due();
  await f.reviewer.tick();
  await f.complete();
  assert.equal(f.posts.length, 2);
  assert.equal(f.posts[0].comments.length, 1);
  assert.equal(f.posts[1].comments.length, 0);
});

test("a real 34-file checkout reviews the tail after 13K, anchors one finding and spends one reservation", async t => {
  const source = await reviewFixture(t);
  for (const file of source.spec.files.slice(0, 33)) {
    source.write(file.filename, `export function cents(amount) {\n  // ${"rounding ".repeat(65)}\n  return amount * 100;\n}\n`);
  }
  source.spec.sha = source.commit("extend the earlier changes beyond 13K");
  source.git("update-ref", "refs/pull/7/head", source.spec.sha);
  const f = await setup(t, source);
  await f.call("projectSetup", { edit: "save", expected: 0, snapshots: false,
    repositories: [{ repo: "owner/repo", branch: "main", lazy: false, scripts: { initialize: "must-not-run" } }] });
  await f.enable("always", { expectedSetup: 1 });
  await f.reviewer.provision();
  assert.equal(f.starts.length, 1);
  const machine = f.starts[0];
  assert.deepEqual(machine.config.variables, {});
  assert.equal(machine.config.repositories[0].scripts, undefined);
  assert.equal(machine.config.snapshot, null);
  assert.equal((await f.call("overview")).workspaces[0].machines.length, 0);
  await f.call("send", { id: machine.id, prompt: "Interfere" }, 404);
  const { history, findings } = await f.complete();
  assert.equal(history[0].state, "Published");
  assert.equal(history[0].coverage.mergeBase, source.mergeBase);
  assert.equal(history[0].coverage.reviewed, 34);
  assert.equal(history[0].coverage.incomplete, false);
  assert.equal(history[0].coverage.completed, f.prompts.length);
  assert(f.prompts.length > 1 && f.prompts.every(p => p.length <= 16000 && p.includes("Trusted nested rules")));
  assert(f.prompts.join("").indexOf("return amount * 1000;") > 13000);
  assert.equal(f.posts.length, 1);
  const post = f.posts[0];
  assert.equal(post.event, "COMMENT");
  assert.equal(post.commit_id, source.spec.sha);
  assert.match(post.body, /34\/34/);
  assert.equal(post.comments.length, 1);
  assert.deepEqual([post.comments[0].path, post.comments[0].line, post.comments[0].side], [target, 3, "RIGHT"]);
  assert.equal(findings[0].posted, true);
  assert.equal((await f.call("usage")).length, 1);
  assert.deepEqual(f.removed, [machine.id]);
  assert.equal((await f.store.one("SELECT work FROM review_rounds")).work, null);
});

test("manual rechecks are idempotent, capped and respect triage and severity", async t => {
  const f = await setup(t);
  await f.enable("manual", { cap: 2 });
  await f.reviewer.tick();
  assert.equal(f.starts.length, 0);
  const request = { run: 7, requestId: randomUUID() };
  await Promise.all([f.settings(request), f.settings(request)]);
  await f.reviewer.tick();
  const first = await f.complete();
  assert.equal(first.history.length, 1);
  assert.equal(first.findings.length, 1);
  await f.settings({ finding: first.findings[0].id, status: "irrelevant" });
  await f.settings({ ...request, requestId: randomUUID() });
  await f.reviewer.tick();
  const second = await f.complete();
  assert.equal(second.history.length, 2);
  assert.equal(second.findings[0].status, "irrelevant");
  assert.equal(f.posts.flatMap(p => p.comments).length, 1);
  assert.match(f.posts[1].body, /New inline comments: 0/);
  await f.settings({ ...request, requestId: randomUUID() }, 409);
  await f.settings({ enabled: false });
  await f.settings({ ...request, requestId: randomUUID() }, 409);
});

test("a push on the last GitHub read prevents even an already prepared review", async t => {
  const f = await setup(t);
  await f.enable();
  await f.reviewer.tick();
  f.onHead = async () => {
    if ((await f.store.one("SELECT state FROM review_rounds")).state === "Publishing") f.pr.head.sha = "f".repeat(40);
  };
  const result = await f.complete();
  assert.equal(result.history[0].state, "Superseded");
  assert.equal(f.posts.length, 0);
  assert.equal(f.removed.length, 1);
});

test("a fully excluded change records coverage without spending machine minutes", async t => {
  const f = await setup(t);
  f.files.push({ filename: "moved.js", status: "renamed", previous_filename: "src/old.js" });
  await f.enable("always", { paths: "src/" });
  await f.reviewer.tick();
  const result = await f.complete();
  assert.equal(f.starts.length, 0);
  assert.equal((await f.call("usage")).length, 0);
  assert.equal(result.history[0].state, "Skipped");
  assert.equal(result.history[0].coverage.incomplete, true);
  assert.equal(result.history[0].coverage.skipped.length, 2);
  assert.equal(f.posts.length, 0);
});

test("a truncated success response does not misreport a submitted review as failed", async t => {
  const f = await setup(t);
  f.truncatedResponse = true;
  await f.enable();
  await f.reviewer.tick();
  const result = await f.complete();
  assert.equal(f.posts.length, 1);
  assert.equal(result.history[0].state, "Publication unconfirmed");
});

test("changing the model pauses reviews and does not count pending files as reviewed", async t => {
  const f = await setup(t);
  await f.enable();
  await f.reviewer.tick();
  await f.call("connect", { provider: "anthropic", key: "sk-ant-api-" + secret() });
  const result = await f.complete();
  assert.equal(result.enabled, false);
  assert.equal(result.mode, "off");
  assert.match(result.error, /connections/);
  assert.equal(result.history[0].state, "Cancelled");
  assert.equal(result.history[0].coverage.reviewed, 0);
  assert.equal(result.history[0].coverage.incomplete, true);
  assert.equal(f.posts.length, 0);
});

test("a lost POST response is not automatically replayed after recovery", async t => {
  const f = await setup(t);
  f.lostResponse = true;
  await f.enable();
  await f.reviewer.tick();
  assert.equal((await f.complete()).history[0].state, "Publication unconfirmed");
  await f.reviewer.recover();
  await f.due();
  await f.reviewer.tick();
  assert.equal(f.posts.length, 1);
  assert.equal(f.starts.length, 1);
  assert.equal(f.removed.length, 1);
});

test("once skips future pushes; every push paginates and marks unreviewable files", async t => {
  const f = await setup(t);
  f.files.unshift(...Array.from({ length: 100 }, (_, i) => ({ filename: `asset-${i}.bin`, status: "added" })));
  await f.enable("once");
  await f.reviewer.tick();
  const first = await f.complete();
  assert.deepEqual(f.pages, [1, 2]);
  assert.equal(first.history[0].coverage.skipped.length, 100);
  assert.match(f.posts[0].body, /Incomplete coverage: 1\/101/);
  f.pr.head.sha = "d".repeat(40);
  await f.due();
  await f.reviewer.tick();
  assert.equal(f.starts.length, 1);
  await f.enable("always");
  await f.reviewer.tick();
  await f.complete();
  assert.equal(f.starts.length, 2);
  assert.equal(f.posts.flatMap(p => p.comments).length, 1);
});

for (const change of ["head", "base", "permission"]) {
  test(`a changed ${change} before publication suppresses the GitHub write and retires the guest`, async t => {
    const f = await setup(t);
    await f.enable();
    await f.reviewer.tick();
    if (change === "permission") await f.call("disconnect", { provider: "github" });
    else f.pr[change].sha = "d".repeat(40);
    const { history } = await f.complete();
    assert.equal(history[0].state, change === "permission" ? "Cancelled" : "Superseded");
    assert.equal(f.posts.length, 0);
    assert.equal(f.removed.length, 1);
  });
}
