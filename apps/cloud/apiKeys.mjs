import { createHash, randomBytes, randomUUID } from "node:crypto";
import { canRun, field, now, requireThat } from "./plans.mjs";
import { resourceAccess } from "./visibility.mjs";
import { credential } from "./artifactPolicy.mjs";

export const apiKeySchema = `
  CREATE TABLE IF NOT EXISTS api_keys(
    id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, workspace TEXT NOT NULL, member TEXT NOT NULL,
    project TEXT REFERENCES projects ON DELETE CASCADE, name TEXT NOT NULL, scopes TEXT NOT NULL,
    created INTEGER NOT NULL, expires INTEGER NOT NULL, "lastUsed" INTEGER, policy TEXT NOT NULL,
    FOREIGN KEY(workspace,member) REFERENCES members(workspace,"user") ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS api_principal ON api_keys(workspace,member);
  CREATE TABLE IF NOT EXISTS api_pins(
    machine TEXT PRIMARY KEY REFERENCES machines ON DELETE CASCADE, model TEXT NOT NULL, github TEXT
  );
  CREATE TABLE IF NOT EXISTS api_writes(
    workspace TEXT NOT NULL, member TEXT NOT NULL, request TEXT NOT NULL, issuer TEXT NOT NULL,
    digest TEXT NOT NULL, created INTEGER NOT NULL, machine TEXT, accepted INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(workspace,member,request), FOREIGN KEY(workspace) REFERENCES workspaces ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS api_daily ON api_writes(issuer,created);`;

export function revokeProjectKeys(store, workspace) {
  return store.run(`DELETE FROM api_keys WHERE workspace=? AND project IS NOT NULL AND NOT EXISTS
    (SELECT 1 FROM projects p WHERE p.id=api_keys.project AND p.workspace=api_keys.workspace
      AND ${resourceAccess("p", "api_keys.member")})`, workspace);
}

const scopes = ["tasks:create", "tasks:events", "tasks:reply", "usage:read"];
const digest = value => createHash("sha256").update(value).digest("hex");
const unauthorized = "Invalid API key.";
const stale = "The approved account, rate or project setup changed. Create a new key.";

function describe({ id, name, project, scopes, created, expires, lastUsed, policy }) {
  const { harness = null, modelProvider = null, size = null, dailyLimit = null } = JSON.parse(policy);
  return { id, name, project, scopes: JSON.parse(scopes), created, expires, lastUsed, harness, modelProvider, size, dailyLimit };
}

export function apiKeys(store, models, catalog, verify) {
  const { one, all, run, access, paid, atomic } = store;

  async function projectFor(workspace, member, id) {
    const p = await one(`SELECT p.*,d.archived,d.branch,c.updated AS copy,
      COALESCE((SELECT MAX(version) FROM project_recipes WHERE project=p.id),0) AS setup
      FROM projects p LEFT JOIN project_details d ON d.project=p.id LEFT JOIN project_copies c ON c.project=p.id
      WHERE p.id=? AND p.workspace=?`, id, workspace);
    requireThat(p && !p.archived && await store.allowed(p, member), "Project unavailable.", 403);
    return p;
  }

  async function approve(w, member, project, config, changed = stale) {
    const { harness, modelProvider, size, consent } = config;
    requireThat(typeof harness === "string" && Object.hasOwn(catalog.agents, harness) &&
      catalog.agents[harness].includes(modelProvider), "Choose a supported agent.");
    const rates = size && catalog.availableSizes ? await catalog.availableSizes() : catalog.sizes;
    const rate = size && rates.find(item => item.id === size);
    if (size) requireThat(rate && canRun(w.plan, rate), "Machine size unavailable.", 403);
    const versions = await models.versions(member);
    requireThat(versions[modelProvider] && consent?.model === versions[modelProvider] &&
      consent.github === (versions.github ?? null) && (!size || !project.repo || versions.github || catalog.local) &&
      consent.weight === (rate?.weight ?? null) && consent.setup === project.setup &&
      consent.copy === project.copy && consent.branch === (project.branch ?? ""), changed, 409);
    return { model: consent.model, github: consent.github, weight: consent.weight,
      setup: consent.setup, copy: consent.copy, branch: consent.branch };
  }

  async function manage(action, workspace, member, data) {
    requireThat(catalog.apiAccess, "API access is unavailable.", 403);
    return atomic(async () => {
      const w = await access(workspace, member, false, true);
      if (action === "apiKeyList") {
        const rows = await all("SELECT * FROM api_keys WHERE workspace=? AND member=? ORDER BY created DESC,id", workspace, member);
        return { keys: rows.map(describe) };
      }
      if (action === "apiKeyRevoke") {
        const result = await run("DELETE FROM api_keys WHERE workspace=? AND member=? AND id=?", workspace, member, field(data.id, "key"));
        requireThat(result.changes, "Key not found.", 404);
        return;
      }
      paid(w);
      await verify?.(w, member);
      const name = field(data.name, "key name", 60);
      requireThat(!credential.test(name) && !/[\p{Cc}\p{Cf}]/u.test(name), "Choose a name without credentials or control characters.");
      const selected = data.scopes;
      requireThat(Array.isArray(selected) && selected.length && selected.length === new Set(selected).size &&
        selected.every(s => scopes.includes(s)), "Choose valid scopes.");
      requireThat([1,7,30,90].includes(data.days), "Choose an expiry.");
      const tasks = selected.some(s => s.startsWith("tasks:"));
      const create = selected.includes("tasks:create");
      const write = create || selected.includes("tasks:reply");
      requireThat(tasks || data.project == null, "Usage covers the workspace.");
      const project = tasks ? await projectFor(workspace, member, field(data.project, "project")) : null;
      const policy = {};
      if (write) {
        requireThat(Number.isInteger(data.dailyLimit) && data.dailyLimit >= 1 && data.dailyLimit <= 100, "Choose a daily write limit from 1 to 100.");
        policy.harness = data.harness;
        policy.modelProvider = data.modelProvider;
        policy.dailyLimit = data.dailyLimit;
        if (create) policy.size = field(data.size, "size");
        policy.consent = await approve(w, member, project, { ...policy, consent: data.consent });
      }
      const { count } = await one("SELECT COUNT(*) AS count FROM api_keys WHERE workspace=? AND member=?", workspace, member);
      requireThat(Number(count) < 20, "Revoke an old key before adding another.", 409);
      const token = "sk-carbon-" + randomBytes(32).toString("base64url");
      const created = now();
      const row = await one(`INSERT INTO api_keys(id,digest,workspace,member,project,name,scopes,created,expires,policy)
        VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING *`, randomUUID(), digest(token), workspace, member, project?.id ?? null,
        name, JSON.stringify(selected), created, created + data.days * 86400, JSON.stringify(policy));
      return { key: describe(row), token };
    });
  }

  function authenticate(header, scope) {
    const match = /^Bearer (sk-carbon-[\w-]{43})$/i.exec(header ?? "");
    requireThat(match, unauthorized, 401);
    return authorize("digest", digest(match[1]), scope);
  }
  function authorize(column, value, scope) {
    return async (lock = false) => {
      const key = await one(`SELECT id,workspace,member,project,scopes,policy,expires,"lastUsed"
        FROM api_keys WHERE ${column}=? AND expires>?`, value, now());
      requireThat(key, unauthorized, 401);
      const { workspace, member } = key;
      const granted = JSON.parse(key.scopes);
      requireThat(scope === "receipt" ? granted.some(s => s === "tasks:create" || s === "tasks:reply") :
        granted.includes(scope), "Scope not granted.", 403);
      const w = await access(workspace, member, false, lock);
      paid(w);
      const verified = await verify?.(w, member);
      const project = key.project && await projectFor(workspace, member, key.project);
      const policy = JSON.parse(key.policy);
      if (scope === "tasks:create" || scope === "tasks:reply") await approve(w, member, project, policy);
      if (lock || key.lastUsed == null || key.lastUsed < now() - 60) {
        const updated = await run(`UPDATE api_keys SET "lastUsed"=? WHERE id=? AND expires>?`, now(), key.id, now());
        requireThat(updated.changes, unauthorized, 401);
      } else {
        requireThat(await one("SELECT 1 FROM api_keys WHERE id=? AND expires>?", key.id, now()), unauthorized, 401);
      }
      return { key, policy, w, member, verifiedUntil: verified?.verifiedUntil };
    };
  }
  async function desktop(workspace, member, { session, project, size, consent }, lock, readOnly = false) {
    const w = await access(workspace, member, false, lock);
    paid(w);
    const verified = await verify(w, member);
    const login = await one(`SELECT "expiresAt" FROM session WHERE id=? AND "userId"=?`, session, member);
    const expires = login && Math.floor(new Date(login.expiresAt).getTime() / 1000);
    requireThat(expires > now(), "This sign-in has ended.", 403);
    requireThat(field(project, "project") === project, "Check project.");
    const p = await projectFor(workspace, member, project);
    const key = { id: "desktop:" + digest(JSON.stringify([workspace, member, project])), project, expires, desktop: true };
    if (readOnly) return { w, member, key };
    const policy = { harness: "claude_code", modelProvider: "anthropic", size: field(size, "size"), dailyLimit: 100 };
    policy.consent = await approve(w, member, p, { ...policy, consent }, "The connection or project changed. Refresh before sending.");
    return { w, member, policy, key, verifiedUntil: verified?.verifiedUntil };
  }
  return { manage, authenticate, desktop, byId: (id, scope) => authorize("id", id, scope) };
}
