import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, verify } from "node:crypto";
import { githubPublisher } from "./publicationGithub.mjs";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const env = {
  GITHUB_APP_ID: "27", GITHUB_APP_SLUG: "sample",
  GITHUB_APP_PRIVATE_KEY: privateKey.export({ format: "pem", type: "pkcs1" }).replaceAll("\n", "\\n"),
};
const repo = "example/test", branch = "carbon/task-" + randomUUID(), base = "main";
const before = "1".repeat(40), after = "2".repeat(40);
const author = "sample[bot]";
const b64 = s => Buffer.from(s).toString("base64");
const changes = [
  { path: "src/a.txt", original: b64("before\n"), content: b64("after\n") },
  { path: "src/b.txt", original: b64("gone\n"), content: null },
  { path: "src/new.bin", original: null, content: "AAH/" },
];
const root = "0c69c87f080e1710469cc5f8c33219f65fc61897";
const src = "ba6ab3cca6a4c41ffd0cfb0384da1a7098f08d63";
const edited = "08ebfe2f16bcbc154f4a1be6f6c911d853d3636a";

function setup() {
  const key = randomUUID();
  const tokens = new Map(), writes = [], calls = [];
  const project = { id: 81, full_name: repo, permissions: { push: true }, default_branch: base };
  const installation = { id: 91, app_id: 27, app_slug: env.GITHUB_APP_SLUG };
  const user = { id: 5, login: "reader" };
  const pr = {
    number: 8, state: "open", draft: false, mergeable: true, mergeable_state: "clean",
    html_url: `https://github.com/${repo}/pull/8`, head: { repo: { id: 81 }, sha: after, ref: branch },
    base: { repo: { id: 81 }, sha: before, ref: base },
  };
  const routes = {
    [`/branches/${encodeURIComponent(branch)}`]: { name: branch, commit: { sha: before }, protected: false },
    [`/rules/branches/${encodeURIComponent(branch)}`]: [],
    [`/git/commits/${before}`]: { sha: before, tree: { sha: root } },
    [`/git/trees/${root}`]: { tree: [
      { path: "src", mode: "040000", sha: src },
      { path: "src.txt", mode: "100644", sha: "efbf15dcb2adb5370eb540307029532fb5621b75" },
    ] },
    [`/git/trees/${src}`]: { tree: [
      { path: "a.txt", mode: "100644", sha: "90be1f3056c4f471f977a28497b8d4b392c55a02" },
      { path: "b.txt", mode: "100644", sha: "286c5f5776916d7d7d5849988ca9d83e722cf9c2" },
    ] },
    [`/commits/${after}`]: { sha: after, author: { login: author }, committer: { login: "web-flow" }, parents: [{ sha: before }],
      commit: { message: "Update", verification: { verified: true }, tree: { sha: edited } } },
    [`/commits/${after}/check-runs`]: { total_count: 1, check_runs: [{ id: 45, name: "test", status: "completed", conclusion: "success" }] },
    [`/commits/${after}/status`]: { total_count: 1, statuses: [{ id: 35, context: "build", state: "success" }] },
    "/pulls/8": pr, "/pulls": [pr], "/issues/8/comments": [], "/pulls/8/reviews": [], "/pulls/8/comments": [],
    "POST /graphql": { data: { createCommitOnBranch: { commit: { oid: after, tree: { oid: edited } } } } },
    "POST /git/refs": {}, "POST /pulls": pr, "POST /pulls/8/comments/6/replies": {}, "PUT /pulls/8/merge": { merged: true },
  };
  const request = async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(options.redirect, "error");
    const token = options.headers.authorization.slice(7);
    const { method } = options;
    const body = options.body && JSON.parse(options.body);
    const path = url.pathname.replace("/repos/" + repo, "");
    calls.push({ method, path, query: url.searchParams });
    if (token === key) {
      assert.equal(method, "GET");
      assert.ok(path === "/user" || path === "");
      return Response.json(path === "/user" ? user : project);
    }
    if (!tokens.has(token)) {
      const [head, payload, sig] = token.split(".");
      assert.ok(verify("RSA-SHA256", Buffer.from(head + "." + payload), publicKey, Buffer.from(sig, "base64url")));
      const claims = JSON.parse(Buffer.from(payload, "base64url"));
      assert.equal(claims.iss, env.GITHUB_APP_ID);
      assert.equal(claims.exp - claims.iat, 600);
      if (path === "/installation") return Response.json(installation);
      assert.equal(path, "/app/installations/91/access_tokens");
      assert.deepEqual(body.repository_ids, [81]);
      if (Object.values(body.permissions).includes("write")) assert.equal(calls.at(-2), "guard");
      const access = randomUUID();
      tokens.set(access, body.permissions);
      return Response.json({ token: access, repositories: [{ id: 81 }] });
    }
    const permissions = tokens.get(token);
    if (method === "GET") {
      if (/^\/(issues|pulls)\//.test(path) || path === "/pulls") assert.deepEqual(permissions, { pull_requests: "read" });
      else if (/\/(check-runs|status)$/.test(path)) assert.deepEqual(permissions, { checks: "read", statuses: "read" });
      else assert.deepEqual(permissions, { contents: "read" });
    } else {
      assert.equal(calls.at(-2), "guard");
      writes.push({ method, path, body, permissions });
    }
    const route = method === "GET" ? path : method + " " + path;
    assert.ok(Object.hasOwn(routes, route), "Unexpected route " + route);
    const value = routes[route];
    if (typeof value === "function") return Response.json(value(url));
    return value === null ? new Response(null, { status: 404 }) : Response.json(value);
  };
  const connect = (guard = async () => { calls.push("guard"); }) => githubPublisher(env, request)({ repo, key, guard });
  return { connect, project, user, installation, pr, routes, writes, calls, tokens };
}

test("GitHub publication is opt-in and never accepts a URL or repository traversal", async () => {
  for (const name of Object.keys(env)) assert.equal(githubPublisher({ ...env, [name]: "" }), null);
  let requests = 0;
  const connect = githubPublisher(env, () => { requests++; });
  for (const repo of ["https://example.org/test", "../other", "demo/..", "demo/a?token", "demo/a#fragment"]) {
    await assert.rejects(connect({ repo, key: randomUUID() }), /repository/);
  }
  assert.equal(requests, 0);
});

test("GitHub outages and rate limits are not permanent authorization failures", async () => {
  for (const [status, headers] of [[503, {}], [429, {}], [403, { "retry-after": "45" }], [403, { "x-ratelimit-remaining": "0" }]]) {
    const connect = githubPublisher(env, async () => new Response(null, { status, headers }));
    await assert.rejects(connect({ repo, key: randomUUID() }), error => error.status === 503);
  }
});

test("publication scopes every token to the repo, creates a dedicated ref and commits the exact Git tree by CAS", async () => {
  const { connect, routes, writes } = setup();
  const client = await connect();
  assert.deepEqual([client.author, client.login, client.repoId, client.defaultBranch], [author, "reader", "81", base]);
  const path = "/branches/" + encodeURIComponent(branch);
  const existing = routes[path];
  routes[path] = null;
  assert.equal(await client.ref(branch), null);
  await client.verifyBase(before, changes);
  await client.createBranch(branch, before);
  assert.deepEqual(writes[0], { path: "/git/refs", method: "POST", permissions: { contents: "write" },
    body: { ref: "refs/heads/" + branch, sha: before } });
  routes[path] = existing;
  assert.equal(await client.ref(branch), before);
  assert.equal(await client.commit(branch, before, "Update", changes), after);
  assert.equal(writes[1].path, "/graphql");
  assert.deepEqual(writes[1].permissions, { contents: "write" });
  assert.match(writes[1].body.query, /createCommitOnBranch/);
  assert.deepEqual(writes[1].body.variables.input, {
    branch: { repositoryNameWithOwner: repo, branchName: branch }, expectedHeadOid: before, message: { headline: "Update" },
    fileChanges: { additions: [{ path: "src/a.txt", contents: b64("after\n") }, { path: "src/new.bin", contents: "AAH/" }],
      deletions: [{ path: "src/b.txt" }] },
  });
  routes["POST /graphql"] = { errors: [{ message: "sensitive upstream error" }] };
  await assert.rejects(client.commit(branch, before, "Update", changes), /exact commit/);
  assert.equal(writes.length, 3);
});

test("every write rechecks identity, push permission, repository and installation, then observes the guard", async () => {
  for (const mutate of [
    s => { s.project.permissions.push = false; }, s => { s.project.id++; }, s => { s.installation.id++; },
    s => { s.user.id++; }, s => { s.installation.suspended_at = "now"; }, s => { s.installation.app_slug = "other"; },
  ]) {
    const state = setup();
    const client = await state.connect();
    mutate(state);
    await assert.rejects(client.open(branch, base, "Test", false, after), e => e.status === 403);
    assert.deepEqual(state.writes, []);
  }
  const { connect, writes, calls } = setup();
  let guarded = 0;
  const client = await connect(async () => {
    if (++guarded === 2) throw new Error("held");
    calls.push("guard");
  });
  assert.equal(await client.ref(branch), before);
  assert.equal(guarded, 0);
  await assert.rejects(client.commit(branch, before, "Update", changes), /held/);
  assert.deepEqual(writes, []);
});

test("no protected branch, changed ref, unsafe path, non-regular mode or mismatched original is published", async () => {
  const { connect, routes, writes } = setup();
  const client = await connect();
  await assert.rejects(client.createBranch(base, before), /dedicated/);
  await assert.rejects(client.createBranch(branch, before), /changed/);
  const path = "/branches/" + encodeURIComponent(branch);
  routes[path].commit.sha = after;
  await assert.rejects(client.commit(branch, before, "Update", changes), /changed/);
  routes[path].commit.sha = before;
  routes[path].protected = true;
  await assert.rejects(client.commit(branch, before, "Update", changes), /protected/);
  routes[path] = null;
  routes["/rules/branches/" + encodeURIComponent(branch)] = [{ type: "pull_request" }];
  await assert.rejects(client.createBranch(branch, before), /protected/);
  for (const path of ["../p", "a/.git/x", ".git/config", "/x"]) {
    await assert.rejects(client.verifyBase(before, [{ ...changes[0], path }]), /path/);
  }
  await assert.rejects(client.verifyBase(before, [{ ...changes[0], original: null }]), /does not match/);
  await assert.rejects(client.verifyBase(before, [{ ...changes[1], original: b64("tampered") }]), /does not match/);
  routes["/git/trees/" + src].tree[0].mode = "120000";
  await assert.rejects(client.verifyBase(before, changes), /regular/);
  routes["/git/trees/" + root].truncated = true;
  await assert.rejects(client.verifyBase(before, changes), /complete tree/);
  assert.deepEqual(writes, []);
});

test("lost commit responses recover only the signed app commit, parent, title and all exact paths and bytes", async () => {
  const { connect, routes } = setup();
  const client = await connect();
  const match = (edits = changes) => client.matches(after, before, "Update", edits);
  assert.ok(await match());
  assert.ok(!await match(changes.slice(0, 2)));
  assert.ok(!await match([{ ...changes[0], content: b64("different") }, ...changes.slice(1)]));
  assert.ok(!await match([{ ...changes[0], path: "src/renamed.txt" }, ...changes.slice(1)]));
  const data = routes["/commits/" + after];
  for (const altered of [
    { author: { login: "someone" } }, { committer: { login: "spoof" } },
    { parents: [{ sha: after }] }, { parents: [...data.parents, { sha: after }] },
    { commit: { ...data.commit, verification: { verified: false } } }, { commit: { ...data.commit, message: "Update\n\nOther" } },
  ]) {
    routes["/commits/" + after] = { ...data, ...altered };
    assert.ok(!await match());
  }
});

test("PR discovery includes closed PRs but never recovers or acts on a fork", async () => {
  const { connect, pr, routes, writes } = setup();
  const client = await connect();
  const fork = { ...pr, number: 10, head: { ...pr.head, repo: { id: 94 } } };
  routes["/pulls"] = url => {
    assert.equal(url.searchParams.get("state"), "all");
    assert.equal(url.searchParams.get("head"), "example:" + branch);
    return [fork, { ...pr, state: "closed" }];
  };
  assert.equal(await client.find(branch, base), 8);
  routes["/pulls"] = [fork];
  assert.equal(await client.find(branch, base), null);
  await assert.rejects(client.open(branch, base, "Update", true, after), /changed/);
  routes["/branches/" + encodeURIComponent(branch)].commit.sha = after;
  assert.equal(await client.open(branch, base, "Update", true, after), 8);
  assert.deepEqual(writes[0].permissions, { pull_requests: "write" });
  assert.deepEqual(writes[0].body, { head: branch, base, title: "Update", draft: true });
  routes["/pulls/10"] = fork;
  await assert.rejects(client.status(10), /belong/);
  await assert.rejects(client.merge(10, after, branch, base), /belong/);
  assert.equal(writes.length, 1);
});

const comment = { id: 6, user: { type: "User", login: "tester" }, author_association: "MEMBER", body: "Fix it" };

test("status reads both forms of CI and shows only human reviews, with trusted stable feedback IDs", async () => {
  const { connect, routes, pr, tokens } = setup();
  const client = await connect();
  pr.mergeable = false;
  routes[`/commits/${after}/check-runs`].check_runs[0].conclusion = "failure";
  routes[`/commits/${after}/status`].statuses[0].state = "error";
  routes["/issues/8/comments"] = [comment, { ...comment, user: { type: "Bot", login: author } },
    { ...comment, id: 15, author_association: "NONE", body: "Untrusted" }];
  routes["/pulls/8/reviews"] = [{ ...comment, author_association: "OWNER", state: "CHANGES_REQUESTED" }];
  routes["/pulls/8/comments"] = [{ ...comment, author_association: "COLLABORATOR", path: "src/a.txt", line: 7 }];
  const result = await client.status(8);
  assert.equal(result.conflict, true);
  assert.equal(result.mergeable, false);
  assert.deepEqual(result.checks, [{ name: "test", state: "failure" }, { name: "build", state: "failure" }]);
  assert.equal(result.reviews.length, 4);
  assert.equal(result.reviews.at(-1).comment, 6);
  assert.deepEqual(result.feedback.map(f => f.id), [
    `${after}:check:45`, `${after}:status:35`, "issue:6", "review:6", "inline:6", `conflict:${after}:${before}`,
  ]);
  assert.ok(result.feedback.every(f => !f.text.includes("Untrusted")));
  assert.deepEqual(result.feedback, (await client.status(8)).feedback);
  assert.deepEqual([...tokens.values()].at(-1), { checks: "read", statuses: "read" });
  pr.state = "closed";
  pr.merged = true;
  assert.equal((await client.status(8)).state, "merged");
});

test("skipped and neutral runs block merge without reporting a failure to fix", async () => {
  const { connect, routes, writes } = setup();
  const client = await connect();
  for (const conclusion of ["skipped", "neutral"]) {
    routes[`/commits/${after}/check-runs`].check_runs[0].conclusion = conclusion;
    const result = await client.status(8);
    assert.deepEqual(result.checks, [{ name: "test", state: conclusion }, { name: "build", state: "success" }]);
    assert.equal(result.mergeable, false);
    assert.deepEqual(result.feedback, []);
    await assert.rejects(client.merge(8, after, branch, base), /not ready/);
  }
  assert.deepEqual(writes, []);
});

test("merge rechecks both CI sources after write authorization, even with an unchanged PR", async () => {
  for (const [source, changed] of [
    ["check-runs", { total_count: 1, check_runs: [{ name: "test", status: "queued" }] }],
    ["status", { total_count: 1, statuses: [{ context: "build", state: "failure" }] }],
  ]) {
    const { connect, routes, writes, calls } = setup();
    const client = await connect();
    const path = `/commits/${after}/${source}`;
    const green = routes[path];
    routes[path] = () => calls.includes("guard") ? changed : green;
    await assert.rejects(client.merge(8, after, branch, base), /changed|not ready/);
    assert.deepEqual(writes, []);
  }
});

test("inline replies verify membership on the PR and current head, and reply to the thread root", async () => {
  const { connect, routes, writes } = setup();
  const client = await connect();
  await assert.rejects(client.reply(8, 6, "Reply", after, branch, base), /Choose a comment/);
  routes["/pulls/8/comments"] = [comment, { ...comment, id: 15, in_reply_to_id: 6 }];
  await assert.rejects(client.reply(8, 15, "Reply", before, branch, base), /changed/);
  await client.reply(8, 15, "Reply", after, branch, base);
  assert.deepEqual(writes, [{ method: "POST", path: "/pulls/8/comments/6/replies", body: { body: "Reply" },
    permissions: { pull_requests: "write" } }]);
});

test("a retargeted, closed or moved PR cannot receive an update, reply or merge", async () => {
  const { connect, routes, writes, pr } = setup();
  const client = await connect();
  routes["/pulls/8/comments"] = [comment];
  for (const change of [
    { base: { ...pr.base, ref: "release" } }, { head: { ...pr.head, sha: before, ref: "other" } },
    { head: { ...pr.head, sha: after } }, { head: { ...pr.head, sha: before }, state: "closed" },
  ]) {
    routes["/pulls/8"] = { ...pr, head: { ...pr.head, sha: before }, ...change };
    await assert.rejects(client.commit(branch, before, "Update", changes, 8, base), /changed/);
    await assert.rejects(client.reply(8, 6, "Reply", before, branch, base), /changed/);
    await assert.rejects(client.merge(8, before, branch, base), /changed/);
  }
  assert.deepEqual(writes, []);
  routes["/pulls/8"] = { ...pr, head: { ...pr.head, sha: before } };
  assert.equal(await client.commit(branch, before, "Update", changes, 8, base), after);
});

test("merge requires GitHub readiness, a complete green check list and the exact head, including on the final PUT", async () => {
  const { connect, routes, writes, pr } = setup();
  const client = await connect();
  const merge = () => client.merge(8, after, branch, base);
  await assert.rejects(client.merge(8, before, branch, base), /changed/);
  for (const state of [{ draft: true }, { state: "closed" }, { mergeable: null }, { mergeable_state: "blocked" }]) {
    routes["/pulls/8"] = { ...pr, ...state };
    await assert.rejects(merge(), /not ready|changed/);
  }
  routes["/pulls/8"] = pr;
  const runs = routes[`/commits/${after}/check-runs`];
  runs.total_count = 101;
  await assert.rejects(merge(), /Incomplete/);
  runs.total_count = 1;
  runs.check_runs[0].status = "queued";
  await assert.rejects(merge(), /not ready/);
  runs.check_runs[0].status = "completed";
  routes[`/commits/${after}/status`].statuses[0].state = "failure";
  await assert.rejects(merge(), /not ready/);
  routes[`/commits/${after}/status`].statuses[0].state = "success";
  let reads = 0;
  routes["/pulls/8"] = () => ++reads === 1 ? pr : { ...pr, draft: true };
  await assert.rejects(merge(), /changed/);
  routes["/pulls/8"] = pr;
  await merge();
  assert.deepEqual(writes, [{ method: "PUT", path: "/pulls/8/merge", body: { sha: after }, permissions: { contents: "write" } }]);
});
