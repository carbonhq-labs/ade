import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { field, now, Refusal, requireThat } from "./plans.mjs";

export const recipeSchema = `
  CREATE TABLE IF NOT EXISTS project_recipes(
    project TEXT REFERENCES projects ON DELETE CASCADE, version INTEGER NOT NULL,
    at INTEGER NOT NULL, source TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(project,version)
  );
  CREATE TABLE IF NOT EXISTS recipe_sync(
    project TEXT PRIMARY KEY REFERENCES projects ON DELETE CASCADE, version INTEGER NOT NULL, due INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS recipe_due ON recipe_sync(due);`;

const limit = 350 * 1024;
const oid = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const sections = ["scripts", "timeouts", "startup", "commands"];

function fields(value, keys) {
  requireThat(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key)), "Check the setup fields.");
}

export function location(repo, branch) {
  requireThat(typeof repo === "string" && repo.length <= 180 &&
    /^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i.test(repo), "Use a GitHub repository such as owner/repo.");
  requireThat(branch === "" || (typeof branch === "string" && branch.length <= 200 && branch !== "HEAD" &&
    /^[a-z0-9_][a-z0-9_./-]*$/i.test(branch) && !branch.includes("..") && !branch.endsWith(".") &&
    branch.split("/").every(part => part && !part.startsWith(".") && !part.endsWith(".lock"))), "Choose a valid branch.");
}

function seconds(value, min, max) {
  requireThat(Number.isInteger(value) && value >= min && value <= max, `Choose a timeout from ${min} to ${max} seconds.`);
  return value;
}

function script(value) {
  requireThat(typeof value === "string" && !value.includes("\0") && Buffer.byteLength(value) <= 65536, "Check the setup script.");
  return value;
}

function entries(list = [], startup = false) {
  const names = new Set();
  requireThat(Array.isArray(list) && list.length <= 50, "Use up to 50 entries.");
  return list.map(entry => {
    fields(entry, startup ? ["name", "command", "timeout", "port"] : ["name", "command", "timeout"]);
    const name = field(entry.name, "entry name");
    requireThat(!/[\x00-\x1f\x7f]/.test(name) && !names.has(name.toLowerCase()), "Choose distinct, single-line names.");
    names.add(name.toLowerCase());
    const command = script(entry.command);
    requireThat(command.trim(), "Enter a command.");
    requireThat(startup || Buffer.byteLength(command) <= 8192, "Use up to 8 KB for a named command.");
    const { timeout = startup ? 30 : 600 } = entry;
    if (startup) seconds(timeout, 1, 3600);
    else seconds(timeout, 60, 21600);
    const result = { name, command, timeout };
    if (entry.port !== undefined) {
      requireThat(Number.isInteger(entry.port) && entry.port >= 1 && entry.port <= 65535, "Choose a valid port.");
      result.port = entry.port;
    }
    return result;
  });
}

function phases({ scripts = {}, timeouts = {}, startup, commands }) {
  fields(scripts, ["initialize", "refresh"]);
  fields(timeouts, ["initialize", "refresh"]);
  const result = { scripts: {}, timeouts: {}, startup: entries(startup, true), commands: entries(commands) };
  for (const phase of ["initialize", "refresh"]) {
    result.scripts[phase] = script(scripts[phase] === undefined ? "" : scripts[phase]);
    result.timeouts[phase] = seconds(timeouts[phase] === undefined ? 600 : timeouts[phase], 60, 3600);
  }
  return result;
}

function validate(p, repositories) {
  requireThat(Array.isArray(repositories) && repositories.length >= 1 && repositories.length <= 8, "Choose one to eight repositories.");
  const seen = new Set();
  return repositories.map((item, index) => {
    fields(item, ["repo", "branch", "lazy", "fromFile", "sha", ...sections]);
    const { repo, branch, lazy, fromFile = false } = item;
    requireThat(typeof lazy === "boolean" && typeof fromFile === "boolean", "Check repository settings.");
    requireThat(index || (repo === p.repo && !lazy), "Keep the primary repository first and always cloned.");
    if (repo === "") requireThat(!index && !fromFile && branch === "", "Choose a repository first.");
    else location(repo, branch);
    requireThat(!seen.has(repo.toLowerCase()), "Choose distinct repositories.");
    seen.add(repo.toLowerCase());
    return { repo, branch, lazy, ...phases(item), ...(fromFile && { fromFile }) };
  });
}

export function recipes(store, models, authSecret, fetcher = fetch) {
  const { one, all, run } = store;
  const key = hkdfSync("sha256", authSecret, "", "carbon/recipes/v1", 32);
  function decode({ project, version, at, source, data }) {
    const [nonce, tag, body] = JSON.parse(data).map(s => Buffer.from(s, "base64"));
    const cipher = createDecipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([project, version, at, source])));
    cipher.setAuthTag(tag);
    return { version, ...JSON.parse(Buffer.concat([cipher.update(body), cipher.final()]).toString()) };
  }

  async function current(p) {
    const row = await one("SELECT * FROM project_recipes WHERE project=? ORDER BY version DESC LIMIT 1", p.id);
    if (row) return decode(row);
    const branch = p.branch ?? (await one("SELECT branch FROM project_details WHERE project=?", p.id))?.branch ?? "";
    return { version: 0, repositories: [{ repo: p.repo, branch, lazy: false, ...phases({}) }], snapshots: false };
  }

  async function project(workspace, id, uid, edit, lock = false) {
    store.paid(await store.access(workspace, uid, false, lock));
    const p = await one(`SELECT p.*,d.archived,d.branch FROM projects p LEFT JOIN project_details d ON d.project=p.id
      WHERE p.workspace=? AND p.id=?`, workspace, id);
    requireThat(p && await store.allowed(p, uid), "You don’t have access to this project.", 403);
    requireThat(!edit || p.creator === uid, "Only the project creator can edit setup.", 403);
    requireThat(!p.archived, "Restore this project first.", 409);
    return p;
  }

  async function github(uid, repo, path) {
    const token = await models.read(uid, "github");
    requireThat(token, "Connect GitHub first.", 409);
    try {
      const res = await fetcher("https://api.github.com/repos/" + repo + path, {
        method: "GET", redirect: "error", signal: AbortSignal.timeout(15000),
        headers: { authorization: "Bearer " + token, "user-agent": "Carbon", accept: "application/vnd.github+json" },
      });
      if (res.ok) return await res.json();
      await res.body?.cancel();
    } catch {
      throw new Refusal(502, "Couldn’t read setup data from GitHub.");
    }
    throw new Refusal(409, "Check GitHub access, the configured branch and the setup file.");
  }

  async function heads(p, uid, repositories) {
    await project(p.workspace, p.id, uid, false);
    const selected = repositories.filter(r => r.repo !== "");
    for (const { repo, branch } of selected) location(repo, branch);
    const result = await Promise.all(selected.map(async ({ repo, branch }) => {
      const name = branch || (await github(uid, repo, ""))?.default_branch;
      requireThat(name, "GitHub returned no default branch.", 409);
      location(repo, name);
      const ref = await github(uid, repo, "/branches/" + encodeURIComponent(name));
      requireThat(ref?.name === name && oid(ref.commit?.sha), "Couldn’t resolve the configured branch.", 409);
      return [repo, ref.commit.sha];
    }));
    await project(p.workspace, p.id, uid, false);
    return Object.fromEntries(result);
  }

  async function sync(p, repositories) {
    const refs = await heads(p, p.creator, repositories.filter(r => r.fromFile));
    return Promise.all(repositories.map(async r => {
      if (!r.fromFile) return r;
      const file = await github(p.creator, r.repo, "/contents/.carbon/setup.json?ref=" + refs[r.repo]);
      requireThat(file?.type === "file" && file.encoding === "base64" && oid(file.sha) &&
        typeof file.content === "string" && file.content.length <= 2 * limit, "Check .carbon/setup.json.");
      const encoded = file.content.replace(/[\r\n]/g, "");
      const bytes = Buffer.from(encoded, "base64");
      requireThat(bytes.length <= limit && bytes.toString("base64") === encoded, "Check .carbon/setup.json.");
      let data;
      try { data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
      catch { throw new Refusal(400, "Invalid JSON in .carbon/setup.json."); }
      fields(data, ["format_version", ...sections]);
      requireThat(data.format_version === undefined || data.format_version === 1, "Use setup format version 1.");
      return { ...r, ...phases(data), sha: file.sha };
    }));
  }

  async function append(p, version, source, repositories, snapshots) {
    const at = now();
    const data = JSON.stringify({ repositories, snapshots });
    requireThat(Buffer.byteLength(data) <= limit, "Use up to 350 KB for setup.");
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([p.id, version, at, source])));
    const body = Buffer.concat([cipher.update(data), cipher.final()]);
    const encrypted = JSON.stringify([nonce, cipher.getAuthTag(), body].map(s => s.toString("base64")));
    await run("INSERT INTO project_recipes VALUES(?,?,?,?,?)", p.id, version, at, source, encrypted);
    const branch = repositories[0].branch || null;
    if (branch !== p.branch) {
      await run(`INSERT INTO project_details VALUES(?,?,?,NULL,'',0,?) ON CONFLICT(project) DO UPDATE SET
        branch=excluded.branch,updated=excluded.updated`, p.id, p.repo, branch, at);
    }
    return { version, repositories, snapshots };
  }

  async function dispatch(w, uid, data) {
    const id = field(data.project, "project");
    const { edit, expected } = data;
    requireThat(edit === undefined || ["save", "sync", "rollback"].includes(edit), "Unknown setup action.");
    async function load(lock) {
      const p = await project(w.id, id, uid, edit, lock);
      const setup = await current(p);
      requireThat(!edit || setup.version === expected, "Setup changed. Reload before saving.", 409);
      return { p, setup };
    }
    let next;
    if (edit === "save" || edit === "sync") {
      const { p, setup } = await load(false);
      if (edit === "save") {
        requireThat(typeof data.snapshots === "boolean", "Choose whether to enable snapshots.");
        next = { repositories: validate(p, data.repositories), snapshots: data.snapshots };
      } else next = setup;
      if (next.repositories.some(r => r.fromFile)) next.repositories = await sync(p, next.repositories);
    }
    return store.atomic(async () => {
      let { p, setup } = await load(true);
      if (edit) {
        let source = edit;
        if (edit === "rollback") {
          requireThat(Number.isInteger(data.version) && data.version > 0 && data.version < expected, "Choose an earlier version.");
          next = decode(await one("SELECT * FROM project_recipes WHERE project=? AND version=?", id, data.version));
          source = "rollback " + data.version;
        }
        if (edit !== "sync" || JSON.stringify(next.repositories) !== JSON.stringify(setup.repositories)) {
          setup = await append(p, expected + 1, source, next.repositories, next.snapshots);
        }
        await run("DELETE FROM recipe_sync WHERE project=?", id);
        if (edit !== "rollback" && setup.repositories.some(r => r.fromFile)) {
          await run("INSERT INTO recipe_sync VALUES(?,?,?)", id, setup.version, now() + 3600);
        }
      }
      const history = await all("SELECT version,at,source FROM project_recipes WHERE project=? ORDER BY version DESC", id);
      return { ...setup, history };
    });
  }

  async function tick() {
    const due = await all(`SELECT p.workspace,p.creator,s.project,s.version FROM recipe_sync s
      JOIN projects p ON p.id=s.project WHERE s.due<=?`, now());
    for (const row of due) {
      const claim = await run("UPDATE recipe_sync SET due=? WHERE project=? AND version=? AND due<=?", now() + 3600, row.project, row.version, now());
      if (!claim.changes) continue;
      try {
        await dispatch({ id: row.workspace }, row.creator, { project: row.project, edit: "sync", expected: row.version });
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
      }
    }
  }
  return { dispatch, current, tick, heads };
}
