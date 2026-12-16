import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { githubPublisher } from "./publicationGithub.mjs";
import { local } from "./local.mjs";

const check = 'require("node:assert/strict").equal(require("./label.cjs")(1), "1 item");\n';
const allowed = [
  'module.exports = count => count + " item";\n',
  'module.exports = count => count + (count === 1 ? " item" : " items");\n',
];

export async function deliveryGithub(t) {
  const home = await mkdtemp(join(tmpdir(), "carbon-delivery-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const repo = "studio/demo", cwd = join(home, "demo");
  execFileSync("git", ["init", "-q", "-b", "main", "--object-format=sha1", cwd]);
  const git = (args, input) => execFileSync("git", args, { cwd, input, encoding: "utf8" });
  const oid = (...args) => git(args).trim();
  writeFileSync(join(cwd, "label.cjs"), 'module.exports = count => "items";\n');
  writeFileSync(join(cwd, "check.cjs"), check);
  git(["add", "."]);
  git(["commit", "-qm", "Initial labels"]);
  const baseSha = oid("rev-parse", "HEAD");
  const key = randomUUID(), token = randomUUID();
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const env = { GITHUB_APP_ID: "27", GITHUB_APP_SLUG: "delivery",
    GITHUB_APP_PRIVATE_KEY: privateKey.export({ format: "pem", type: "pkcs1" }) };
  const state = { pushes: [], opens: 0, replies: [], merges: 0, reviews: [], writable: true };
  const project = { id: 81, full_name: repo, default_branch: "main" };
  let branch, draft;
  const head = () => oid("rev-parse", "refs/heads/" + branch);
  const pull = () => ({
    number: 7, state: "open", draft, mergeable: true, mergeable_state: "clean",
    html_url: `https://github.com/${repo}/pull/7`, head: { repo: project, ref: branch, sha: head() },
    base: { repo: project, ref: "main", sha: baseSha },
  });

  function commit({ branch: target, expectedHeadOid, fileChanges, message }) {
    assert.ok(branch);
    assert.deepEqual(target, { repositoryNameWithOwner: repo, branchName: branch });
    assert.equal(expectedHeadOid, head());
    const contents = fileChanges.additions[0]?.contents;
    const source = allowed.find(text => Buffer.from(text).toString("base64") === contents);
    assert.ok(source, "Only fixture label implementations can be published");
    assert.deepEqual(fileChanges, { additions: [{ path: "label.cjs", contents }], deletions: [] });
    const blob = git(["hash-object", "-w", "--stdin"], source).trim();
    const tree = git(["mktree"], git(["ls-tree", baseSha, "check.cjs"]) + `100644 blob ${blob}\tlabel.cjs\n`).trim();
    const sha = git(["commit-tree", tree, "-p", expectedHeadOid], message.headline + "\n").trim();
    git(["update-ref", "refs/heads/" + branch, sha, expectedHeadOid]);
    state.pushes.push(sha);
    return { data: { createCommitOnBranch: { commit: { oid: sha, tree: { oid: tree } } } } };
  }

  const runs = new Map();
  function checks(sha) {
    if (runs.has(sha)) return runs.get(sha);
    const source = git(["show", sha + ":label.cjs"]);
    assert.ok(allowed.includes(source));
    assert.equal(git(["show", sha + ":check.cjs"]), check);
    writeFileSync(join(home, "label.cjs"), source);
    writeFileSync(join(home, "check.cjs"), check);
    const script = 'require("./check.cjs"); require("node:assert/strict").equal(require("./label.cjs")(2), "2 items");';
    const result = spawnSync(process.execPath, ["-e", script], { cwd: home, env: {} });
    assert.ifError(result.error);
    const run = { id: 1, name: "labels", status: "completed", conclusion: result.status === 0 ? "success" : "failure",
      output: { summary: 'Expected label(1) to return "1 item" and label(2) to return "2 items".' } };
    runs.set(sha, { total_count: 1, check_runs: [run] });
    return runs.get(sha);
  }

  async function request(input, { method, headers, body }) {
    const url = new URL(input);
    assert.equal(url.origin, "https://api.github.com");
    const prefix = "/repos/" + repo;
    const route = method + " " + url.pathname;
    const data = body && JSON.parse(body);
    const json = Response.json;
    if (route === "GET /user" || route === "GET " + prefix) {
      assert.ok(headers.authorization === "Bearer " + key);
      return json(url.pathname === "/user" ? { id: 5, login: "owner" } : { ...project, permissions: { push: state.writable } });
    }
    if (route === `GET ${prefix}/installation`) return json({ id: 91, app_id: 27, app_slug: env.GITHUB_APP_SLUG });
    if (route === "POST /app/installations/91/access_tokens") {
      assert.deepEqual(data.repository_ids, [project.id]);
      return json({ token, repositories: [project] });
    }
    assert.ok(headers.authorization === "Bearer " + token);
    if (route === "POST /graphql") {
      assert.match(data.query, /createCommitOnBranch/);
      return json(commit(data.variables.input));
    }
    assert.ok(url.pathname.startsWith(prefix + "/"));
    const path = url.pathname.slice(prefix.length);
    const action = method + " " + path;
    if (action === "PUT /pulls/7/merge") {
      state.merges++;
      return new Response(null, { status: 405 });
    }
    if (action === "POST /git/refs") {
      assert.equal(branch, undefined);
      assert.equal(data.sha, baseSha);
      assert.match(data.ref, /^refs\/heads\/carbon\/task-[0-9a-f-]{36}$/);
      git(["update-ref", data.ref, baseSha, "0".repeat(40)]);
      branch = data.ref.slice("refs/heads/".length);
      return json({});
    }
    if (action === "GET /pulls") return json(state.opens && url.searchParams.get("head") === "studio:" + branch ? [pull()] : []);
    if (action === "POST /pulls") {
      assert.equal(state.opens, 0);
      assert.equal(data.head, branch);
      assert.equal(data.base, "main");
      draft = data.draft;
      state.opens++;
      return json(pull());
    }
    if (state.opens) {
      if (action === "GET /pulls/7") return json(pull());
      if (action === "GET /issues/7/comments" || action === "GET /pulls/7/reviews") return json([]);
      if (action === "GET /pulls/7/comments") return json(state.reviews);
      if (state.reviews.some(row => action === `POST /pulls/7/comments/${row.in_reply_to_id ?? row.id}/replies`)) {
        state.replies.push(data.body);
        return json({});
      }
    }
    if (method === "GET") {
      if (path.startsWith("/rules/branches/")) return json([]);
      if (path.startsWith("/branches/")) {
        const name = decodeURIComponent(path.slice("/branches/".length));
        if (name !== "main" && name !== branch) return new Response(null, { status: 404 });
        return json({ name, protected: name === "main", commit: { sha: name === "main" ? baseSha : head() } });
      }
      const [, kind, sha, suffix] = path.match(/^\/(git\/trees|git\/commits|commits)\/([a-f0-9]{40})(\/status|\/check-runs)?$/) ?? [];
      if (kind === "git/trees" && !suffix) {
        const tree = git(["ls-tree", sha]).trim().split("\n").map(line => {
          const [mode, type, sha, path] = line.split(/\s+/);
          return { mode, type, sha, path };
        });
        return json({ tree });
      }
      if (kind === "git/commits" && !suffix) return json({ sha, tree: { sha: oid("rev-parse", sha + "^{tree}") } });
      if (kind === "commits" && state.pushes.includes(sha)) {
        if (suffix === "/status") return json({ total_count: 0, statuses: [] });
        if (suffix === "/check-runs") return json(checks(sha));
        return json({ sha, author: { login: "delivery[bot]" }, committer: { login: "web-flow" },
          parents: [{ sha: oid("rev-parse", sha + "^") }], commit: { message: git(["show", "-s", "--format=%s", sha]).trim(),
            verification: { verified: true }, tree: { sha: oid("rev-parse", sha + "^{tree}") } } });
      }
    }
    assert.fail("Unexpected GitHub request: " + route);
  }
  let checkout;
  const projects = new Map();
  function createGuest() {
    return local(new URL("fixture-delivery-agent.mjs", import.meta.url), async (m, path) => {
      execFileSync("git", ["clone", "-q", "--no-local", "--branch", "main", cwd, path]);
      checkout = path;
      projects.set(m.provider ?? m.id, path);
      await m.onCheckout?.({ base: "main", baseSha });
    });
  }
  return { repo, baseSha, key, publisher: githubPublisher(env, request), state, createGuest, projects, get project() { return checkout; } };
}
