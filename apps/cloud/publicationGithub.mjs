import { createHash, sign } from "node:crypto";
import { now, Refusal, requireThat } from "./plans.mjs";

const oid = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const taskRef = /^carbon\/task-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const encode = encodeURIComponent;
const contents = { contents: "read" };
const pulls = { pull_requests: "read" };
const commitMutation = `mutation($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) { commit { oid tree { oid } } }
}`;

function jwt(env) {
  const part = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const time = now();
  const data = part({ alg: "RS256", typ: "JWT" }) + "." +
    part({ iat: time - 60, exp: time + 540, iss: env.GITHUB_APP_ID });
  return data + "." + sign("RSA-SHA256", Buffer.from(data), env.GITHUB_APP_PRIVATE_KEY.replaceAll("\\n", "\n")).toString("base64url");
}

function hash(kind, bytes) {
  return createHash("sha1").update(`${kind} ${bytes.length}\0`).update(bytes).digest("hex");
}

function blob(value) {
  if (value === null) return null;
  requireThat(typeof value === "string", "Missing file content.");
  const bytes = Buffer.from(value, "base64");
  requireThat(bytes.toString("base64") === value, "Invalid file content.");
  return hash("blob", bytes);
}

// Git sorts a directory as if its name ended in "/" and omits the leading zero of its mode.
function treeHash(entries) {
  const sorted = [...entries].map(([name, entry]) => ({
    sort: Buffer.from(name + (entry.mode === "040000" ? "/" : "")),
    bytes: Buffer.concat([Buffer.from(`${entry.mode.replace(/^0/, "")} ${name}\0`), Buffer.from(entry.sha, "hex")]),
  }));
  return hash("tree", Buffer.concat(sorted.sort((a, b) => a.sort.compare(b.sort)).map(e => e.bytes)));
}

// Rebuild only the affected directories. The root hash covers modes, deletions and unreported paths too.
async function editedTree(get, sha, changes, verify = false) {
  requireThat(oid(sha), "Invalid base commit.");
  const root = new Map();
  for (const { path, content, original } of changes) {
    const parts = path.split("/");
    requireThat(parts.every(p => p && !/^(?:\.{1,2}|\.git)$/i.test(p) && !/[\\\0]/.test(p)), "Invalid file path.");
    const name = parts.pop();
    let dir = root;
    for (const p of parts) {
      if (!dir.has(p)) dir.set(p, new Map());
      dir = dir.get(p);
      requireThat(dir instanceof Map, "Overlapping file changes.");
    }
    requireThat(!dir.has(name), "Repeated file change.");
    dir.set(name, { sha: blob(content), original: verify && blob(original) });
  }
  async function edit(id, edits) {
    const tree = id ? await get("/git/trees/" + id) : { tree: [] };
    requireThat(!tree.truncated && Array.isArray(tree.tree), "GitHub could not return the complete tree.", 409);
    const entries = new Map(tree.tree.map(entry => [entry.path, entry]));
    for (const [name, change] of edits) {
      const old = entries.get(name);
      const directory = change instanceof Map;
      const mode = directory ? "040000" : "100644";
      requireThat(!old || old.mode === mode, "Only regular files can be published.", 409);
      if (verify && !directory) requireThat((old?.sha ?? null) === change.original, "Base file does not match GitHub.", 409);
      const next = directory ? await edit(old?.sha, change) : change.sha;
      if (next) entries.set(name, { mode, sha: next });
      else entries.delete(name);
    }
    return entries.size || edits === root ? treeHash(entries) : null;
  }
  const commit = await get("/git/commits/" + sha);
  requireThat(commit.sha === sha && oid(commit.tree?.sha), "Unknown base commit.", 409);
  return edit(commit.tree.sha, root);
}

async function list(get, path, key) {
  const result = [];
  for (let page = 1; page <= 20; page++) {
    const data = await get(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
    const rows = key ? data[key] : data;
    requireThat(Array.isArray(rows), "Incomplete GitHub response.", 409);
    result.push(...rows);
    if (rows.length < 100) {
      requireThat(!key || result.length >= data.total_count, "Incomplete check results.", 409);
      return result;
    }
  }
  throw new Refusal(409, "Too many results to verify this pull request.");
}

const human = row => row.user?.type === "User" && !row.user.login.endsWith("[bot]");
const ready = pr => pr.state === "open" && pr.draft === false && pr.mergeable === true && pr.mergeable_state === "clean";

async function ci(get, head) {
  const [runs, statuses] = await Promise.all([
    list(get, `/commits/${head.sha}/check-runs?filter=latest`, "check_runs"),
    list(get, `/commits/${head.sha}/status`, "statuses"),
  ]);
  const checks = [], feedback = [];
  function check(id, name, state, details) {
    checks.push({ name, state });
    if (state === "failure") feedback.push({ id: `${head.sha}:${id}`, text: `Failed check: ${name}. ${details ?? ""}`.trim() });
  }
  for (const run of runs) {
    const state = ["success", "neutral", "skipped"].includes(run.conclusion) ? run.conclusion : "failure";
    check(`check:${run.id}`, run.name, run.status === "completed" ? state : "pending", run.output?.summary);
  }
  for (const row of statuses) {
    check(`status:${row.id}`, row.context, ["success", "pending"].includes(row.state) ? row.state : "failure", row.description);
  }
  return { checks, feedback, green: checks.length > 0 && checks.every(c => c.state === "success") };
}

async function overview(get, check, pr) {
  const { number, head, base } = pr;
  const [{ checks, feedback, green }, comments, summaries, inline] = await Promise.all([
    ci(check, head),
    list(get, `/issues/${number}/comments`),
    list(get, `/pulls/${number}/reviews`),
    list(get, `/pulls/${number}/comments`),
  ]);
  const reviews = [];
  for (const [kind, rows] of [["issue", comments], ["review", summaries], ["inline", inline]]) {
    for (const row of rows.filter(human)) {
      const author = row.user.login;
      const body = row.body ?? "";
      reviews.push({ author, body, state: row.state ?? "COMMENTED", ...(kind === "inline" && { comment: row.id }) });
      if (body.trim() && !["APPROVED", "DISMISSED"].includes(row.state) &&
        ["OWNER", "MEMBER", "COLLABORATOR"].includes(row.author_association)) {
        const where = kind === "inline" ? ` on ${row.path}:${row.line ?? row.original_line ?? ""}` : "";
        feedback.push({ id: `${kind}:${row.id}`, text: `${author}${where}: ${body}` });
      }
    }
  }
  const conflict = pr.mergeable === false || pr.mergeable_state === "dirty";
  if (conflict) feedback.push({ id: `conflict:${head.sha}:${base.sha}`, text: `Resolve merge conflicts with ${base.ref}.` });
  return {
    branch: head.ref, base: base.ref, head: head.sha, url: pr.html_url, state: pr.merged ? "merged" : pr.state,
    draft: pr.draft, checks, reviews, conflict, mergeable: ready(pr) && green, feedback,
  };
}

export function githubPublisher(env, fetcher = fetch) {
  const { GITHUB_APP_ID: app, GITHUB_APP_SLUG: slug, GITHUB_APP_PRIVATE_KEY: pem } = env;
  if (!app || !slug || !pem) return null;
  async function api(token, path, body, method = body ? "POST" : "GET", optional = false) {
    const res = await fetcher("https://api.github.com" + path, {
      method, redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { authorization: "Bearer " + token, "user-agent": "Carbon", accept: "application/vnd.github+json", "content-type": "application/json" },
      body: body && JSON.stringify(body),
    }).catch(error => {
      if (error instanceof TypeError || ["AbortError", "TimeoutError"].includes(error.name))
        throw new Refusal(503, "GitHub is temporarily unreachable.");
      throw error;
    });
    if (optional && res.status === 404) return null;
    if (res.status >= 500 || [408, 429].includes(res.status) ||
      (res.status === 403 && (res.headers.has("retry-after") || res.headers.get("x-ratelimit-remaining") === "0"))) {
      const error = new Refusal(503, "GitHub is temporarily unavailable. Try again later.");
      error.retryAfter = Math.min(3600, Math.max(0, Number(res.headers.get("retry-after")) || 0,
        Number(res.headers.get("x-ratelimit-reset")) - now() || 0));
      throw error;
    }
    requireThat(res.ok, "GitHub refused publication. Check access, installation permissions and branch rules.", 409);
    return res.json();
  }
  return async ({ repo, key, guard }) => {
    requireThat(typeof repo === "string" && /^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i.test(repo), "Invalid GitHub repository.");
    requireThat(key, "Connect GitHub first.", 403);
    const path = "/repos/" + repo;
    async function access() {
      const [user, project, installation] = await Promise.all([
        api(key, "/user"), api(key, path), api(jwt(env), path + "/installation"),
      ]);
      requireThat(user.login && user.id && project.permissions?.push === true && !project.archived && !project.disabled &&
        project.full_name?.toLowerCase() === repo.toLowerCase() && Number.isSafeInteger(project.id) && project.default_branch,
        "GitHub write access required.", 403);
      requireThat(installation.app_slug === slug && String(installation.app_id) === String(app) && !installation.suspended_at &&
        Number.isSafeInteger(installation.id), "Check the GitHub App installation.", 403);
      return { user, project, installation };
    }
    const { user, project, installation } = await access();
    const author = installation.app_slug + "[bot]";
    const defaultBranch = project.default_branch;
    const repoId = String(project.id);
    async function grant(permissions) {
      const result = await api(jwt(env), `/app/installations/${installation.id}/access_tokens`, {
        repository_ids: [project.id], permissions,
      });
      requireThat(result.token && (!result.repositories ||
        result.repositories.length === 1 && result.repositories[0].id === project.id), "GitHub did not scope access to this repository.", 403);
      return result.token;
    }
    function reader(permissions) {
      let token;
      return async (suffix, optional) => api(await (token ??= grant(permissions)), path + suffix, null, "GET", optional);
    }
    const git = reader(contents);
    const read = reader(pulls);
    const checks = reader({ checks: "read", statuses: "read" });
    async function write(permissions, endpoint, body, recheck, method) {
      const current = await access();
      requireThat(current.user.id === user.id && current.user.login === user.login && current.project.id === project.id &&
        current.project.default_branch === defaultBranch && current.installation.id === installation.id,
        "GitHub account, repository or installation changed.", 403);
      await guard();
      const token = await grant(permissions);
      await recheck();
      await guard();
      return api(token, endpoint, body, method);
    }
    function dedicated(branch) {
      requireThat(taskRef.test(branch) && branch !== defaultBranch, "Choose the dedicated task branch.", 409);
    }
    async function writable(branch, expected) {
      dedicated(branch);
      const [existing, rules] = await Promise.all([
        git("/branches/" + encode(branch), true), git("/rules/branches/" + encode(branch)),
      ]);
      requireThat(Array.isArray(rules) && !rules.length && (!existing || existing.protected === false),
        "Cannot publish to a protected branch.", 409);
      requireThat(existing ? existing.name === branch && existing.commit.sha === expected : expected === null,
        "The task branch changed.", 409);
    }
    function sameRepo(pr) {
      return pr.head.repo?.id === project.id && pr.base.repo?.id === project.id;
    }
    async function pull(number) {
      requireThat(Number.isSafeInteger(number) && number > 0, "Invalid pull request.");
      const pr = await read("/pulls/" + number);
      requireThat(pr.number === number && sameRepo(pr) && oid(pr.head.sha), "The pull request does not belong to this repository.", 409);
      return pr;
    }
    async function target(number, head, branch, base) {
      dedicated(branch);
      const pr = await pull(number);
      requireThat(pr.state === "open" && pr.head.ref === branch && pr.head.sha === head && pr.base.ref === base,
        "Pull request branch, head or base changed.", 409);
      return pr;
    }
    return {
      author, login: user.login, userId: user.id, installationId: installation.id, repoId, defaultBranch,
      async verifyBase(sha, changes) {
        await editedTree(git, sha, changes, true);
      },
      async ref(branch) {
        requireThat(typeof branch === "string" && branch && ![".", ".."].includes(branch), "Invalid branch.");
        const data = await git("/branches/" + encode(branch), true);
        if (!data) return null;
        requireThat(data.name === branch && oid(data.commit.sha), "GitHub branch changed.", 409);
        return data.commit.sha;
      },
      async createBranch(branch, baseSha) {
        dedicated(branch);
        requireThat(oid(baseSha), "Invalid base commit.");
        await write({ contents: "write" }, path + "/git/refs", { ref: "refs/heads/" + branch, sha: baseSha },
          () => writable(branch, null));
      },
      async commit(branch, expectedHead, title, changes, number, base) {
        dedicated(branch);
        const tree = await editedTree(git, expectedHead, changes);
        const fileChanges = { additions: [], deletions: [] };
        for (const { path, content } of changes) {
          if (content === null) fileChanges.deletions.push({ path });
          else fileChanges.additions.push({ path, contents: content });
        }
        const input = { branch: { repositoryNameWithOwner: repo, branchName: branch }, expectedHeadOid: expectedHead,
          message: { headline: title }, fileChanges };
        const response = await write({ contents: "write" }, "/graphql", { query: commitMutation, variables: { input } }, async () => {
          await writable(branch, expectedHead);
          if (number !== undefined) await target(number, expectedHead, branch, base);
        });
        const result = response.data?.createCommitOnBranch?.commit;
        requireThat(!response.errors?.length && oid(result?.oid) && result.tree?.oid === tree, "GitHub could not confirm the exact commit.", 409);
        return result.oid;
      },
      async matches(sha, parent, title, changes) {
        if (!oid(sha) || !oid(parent)) return false;
        const data = await git("/commits/" + sha);
        return data.sha === sha && data.author?.login === author && data.committer?.login === "web-flow" &&
          data.commit.verification?.verified === true &&
          data.parents.length === 1 && data.parents[0].sha === parent && data.commit.message === title &&
          data.commit.tree.sha === await editedTree(git, parent, changes);
      },
      async find(branch, base) {
        dedicated(branch);
        const head = encode(repo.split("/")[0] + ":" + branch);
        const rows = await list(read, `/pulls?state=all&head=${head}`);
        const existing = rows.filter(pr => sameRepo(pr) && pr.head.ref === branch);
        requireThat(!existing.length || (existing.length === 1 && existing[0].base.ref === base),
          "The task branch has a different pull request.", 409);
        return existing[0]?.number ?? null;
      },
      async open(branch, base, title, draft, head) {
        dedicated(branch);
        requireThat(oid(head) && base && branch !== base, "Choose a base branch and task commit.");
        const pr = await write({ pull_requests: "write" }, path + "/pulls", { head: branch, base, title, draft },
          () => writable(branch, head));
        requireThat(sameRepo(pr) && pr.head.ref === branch && pr.head.sha === head && pr.base.ref === base,
          "GitHub returned an unexpected pull request.", 409);
        return pr.number;
      },
      async status(number) {
        return overview(read, checks, await pull(number));
      },
      async reply(number, commentId, body, head, branch, base) {
        requireThat(Number.isSafeInteger(number) && Number.isSafeInteger(commentId), "Invalid review comment.");
        const comments = await list(read, `/pulls/${number}/comments`);
        const row = comments.find(c => c.id === commentId && human(c));
        requireThat(row, "Choose a comment on this pull request.", 409);
        await write({ pull_requests: "write" }, `${path}/pulls/${number}/comments/${row.in_reply_to_id ?? row.id}/replies`,
          { body }, () => target(number, head, branch, base));
      },
      async merge(number, head, branch, base) {
        const pr = await target(number, head, branch, base);
        requireThat(ready(pr) && (await ci(checks, pr.head)).green, "Pull request is not ready to merge.", 409);
        const result = await write({ contents: "write" }, `${path}/pulls/${number}/merge`, { sha: head }, async () => {
          const current = await target(number, head, branch, base);
          requireThat(ready(current) && current.base.sha === pr.base.sha, "Pull request changed.", 409);
          requireThat((await ci(checks, current.head)).green, "Pull request is not ready to merge.", 409);
        }, "PUT");
        requireThat(result.merged === true, "GitHub declined the merge.", 409);
      },
    };
  };
}
