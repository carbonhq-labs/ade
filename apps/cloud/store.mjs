import { reviewSchema } from "./reviews.mjs";
import { artifactSchema, revokeArtifacts } from "./artifacts.mjs";
import { taskActivitySchema, revokeTaskAccess } from "./taskActivity.mjs";
import { apiKeySchema, revokeProjectKeys } from "./apiKeys.mjs";
import { settingsSchema, workflow } from "./settings.mjs";
import { database } from "./database.mjs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { now, plans, requireThat } from "./plans.mjs";

export const secret = () => randomBytes(32).toString("base64url");
export const hash = value => createHash("sha256").update(value).digest("hex");
export { now };

export function open(file, databaseUrl) {
  const connection = database(file, databaseUrl);
  const { db, exec, one, all, run, atomic, postgres, lock } = connection;
  async function initialize() {
    await exec(`
    CREATE TABLE IF NOT EXISTS login_codes(
      id TEXT PRIMARY KEY, challenge TEXT NOT NULL, token TEXT NOT NULL, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspaces(
      id TEXT PRIMARY KEY, name TEXT NOT NULL, owner TEXT REFERENCES "user",
      customer TEXT UNIQUE, subscription TEXT UNIQUE, plan TEXT, period INTEGER, expires INTEGER,
      checkout TEXT${postgres ? ", rowid BIGSERIAL" : ""}
    );
    CREATE TABLE IF NOT EXISTS members(
      workspace TEXT REFERENCES workspaces, "user" TEXT REFERENCES "user", PRIMARY KEY(workspace, "user")
    );
    CREATE TABLE IF NOT EXISTS issue_sources(
      workspace TEXT REFERENCES workspaces ON DELETE CASCADE, tracker TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL,
      PRIMARY KEY(workspace,tracker,id)
    );
    CREATE TABLE IF NOT EXISTS sharing_defaults(
      workspace TEXT REFERENCES workspaces, member TEXT NOT NULL, audience TEXT NOT NULL,
      PRIMARY KEY(workspace,member)
    );
    CREATE TABLE IF NOT EXISTS invites(
      token TEXT PRIMARY KEY, workspace TEXT REFERENCES workspaces, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projects(
      id TEXT PRIMARY KEY, workspace TEXT REFERENCES workspaces, creator TEXT REFERENCES "user",
      repo TEXT NOT NULL, audience TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS grants(
      resource TEXT NOT NULL, "user" TEXT REFERENCES "user", PRIMARY KEY(resource,"user")
    );
    CREATE TABLE IF NOT EXISTS machines(
      id TEXT PRIMARY KEY, workspace TEXT REFERENCES workspaces, creator TEXT REFERENCES "user",
      name TEXT NOT NULL, project TEXT REFERENCES projects, audience TEXT NOT NULL, kind TEXT NOT NULL, size TEXT NOT NULL, weight INTEGER NOT NULL,
      state TEXT NOT NULL, provider TEXT, session TEXT, deadline INTEGER, created INTEGER NOT NULL,
      harness TEXT NOT NULL DEFAULT 'claude_code', "modelProvider" TEXT NOT NULL DEFAULT 'anthropic'
    );
    CREATE TABLE IF NOT EXISTS transcripts(
      id TEXT PRIMARY KEY, workspace TEXT REFERENCES workspaces, creator TEXT NOT NULL, name TEXT NOT NULL,
      audience TEXT NOT NULL, messages TEXT NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_labels(
      resource TEXT PRIMARY KEY, workspace TEXT REFERENCES workspaces, labels TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS project_config(
      project TEXT REFERENCES projects, member TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(project,member)
    );
    CREATE TABLE IF NOT EXISTS usage(
      id ${postgres ? "BIGSERIAL" : "INTEGER"} PRIMARY KEY, machine TEXT REFERENCES machines, workspace TEXT REFERENCES workspaces,
      period INTEGER, started INTEGER, "end" INTEGER, weight INTEGER
    );
    CREATE INDEX IF NOT EXISTS allowance ON usage(workspace, period);
    CREATE INDEX IF NOT EXISTS machine_workspace ON machines(workspace);
    ${settingsSchema}
    ${artifactSchema}
    ${taskActivitySchema(postgres)}
    ${apiKeySchema}
    ${reviewSchema}
  `);
    if (!postgres) {
      const columns = db.prepare("PRAGMA table_info(machines)").all();
      if (!columns.some(c => c.name === "harness")) db.exec("ALTER TABLE machines ADD COLUMN harness TEXT NOT NULL DEFAULT 'claude_code'");
      if (!columns.some(c => c.name === "modelProvider")) db.exec("ALTER TABLE machines ADD COLUMN modelProvider TEXT NOT NULL DEFAULT 'anthropic'");
    }
  }
  async function access(id, uid, ownerOnly = false, writing = false) {
    const w = await one(`SELECT w.* FROM workspaces w JOIN members m ON w.id=m.workspace WHERE w.id=? AND m."user"=?` + (writing ? lock : ""), id, uid);
    requireThat(w && (!ownerOnly || w.owner === uid), "You don’t have access.", 403);
    return w;
  }
  async function admin(id, member) {
    return !!await one("SELECT 1 FROM member_details WHERE workspace=? AND member=? AND role='admin'", id, member);
  }
  function active(w) {
    return w.expires > now() && plans.find(p => p.id === w.plan);
  }
  async function hasPlan(uid) {
    return (await all(`SELECT w.plan,w.expires FROM workspaces w JOIN members m ON w.id=m.workspace WHERE m."user"=?`, uid)).some(active);
  }
  function paid(w) {
    const plan = active(w);
    requireThat(plan, "Choose a paid plan to use this workspace.", 402);
    return plan;
  }
  async function startCapacity(w, at = now()) {
    const plan = paid(w);
    const { running, starts } = await one(`SELECT
      (SELECT COUNT(*) FROM machines WHERE workspace=? AND state NOT IN ('stopped','deleted')) AS running,
      (SELECT COUNT(*) FROM usage WHERE workspace=? AND started>?) AS starts`, w.id, w.id, at - 60);
    return Number(running) < plan.concurrentSandboxes && Number(starts) < plan.startsPerMinute;
  }
  async function allowance(w) {
    const { used, reserved } = await one(`SELECT
      coalesce(sum(${postgres ? "greatest" : "max"}(0,${postgres ? "least" : "min"}("end",?)-started)*weight),0) used,
      coalesce(sum(("end"-started)*weight),0) reserved
      FROM usage WHERE workspace=? AND period=?`, now(), w.id, w.period);
    return { used: Number(used), reserved: Number(reserved) };
  }
  async function create(name, owner) {
    const id = randomUUID();
    await atomic(async () => {
      await run("INSERT INTO workspaces(id,name,owner) VALUES(?,?,?)", id, name, owner);
      await run("INSERT INTO members VALUES(?,?)", id, owner);
      await run("INSERT INTO member_details VALUES(?,?,'owner',?)", id, owner, now());
    });
    return { id };
  }
  async function join(code, uid, email) {
    return await atomic(async () => {
      const w = await one("SELECT w.* FROM workspaces w JOIN invites i ON w.id=i.workspace WHERE token=? AND i.expires>?" + lock, hash(code), now());
      requireThat(w, "This invitation is invalid or has expired.", 404);
      paid(w);
      requireThat(!await one(`SELECT 1 FROM members WHERE workspace=? AND "user"=?`, w.id, uid), "You already belong to this workspace.");
      const target = await one("SELECT email FROM invite_targets WHERE token=?", hash(code));
      requireThat(!target || target.email === email.toLowerCase(), "This invitation belongs to another account.", 403);
      await run("INSERT INTO members VALUES(?,?)", w.id, uid);
      await run("INSERT INTO member_details VALUES(?,?,'member',?)", w.id, uid, now());
      await run("DELETE FROM invites WHERE token=?", hash(code));
      return { id: w.id };
    });
  }
  async function removeMember(id, member) {
    await atomic(async () => {
      await run(`DELETE FROM members WHERE workspace=? AND "user"=?`, id, member);
      await run("DELETE FROM member_details WHERE workspace=? AND member=?", id, member);
      await run("DELETE FROM sharing_defaults WHERE workspace=? AND member=?", id, member);
      await run("UPDATE schedules SET state='Paused' WHERE workspace=? AND (creator=? OR runner=?) AND state!='Deleted'", id, member, member);
      await run("UPDATE shared_items SET assignee=NULL,revision=revision+1 WHERE workspace=? AND assignee=?", id, member);
      for (const table of ["projects", "machines", "transcripts"]) {
        await run(`DELETE FROM grants WHERE resource IN
          (SELECT id FROM ${table} WHERE workspace=? AND (creator=? OR ?=grants."user"))`, id, member, member);
        await run(`UPDATE ${table} SET audience='private' WHERE workspace=? AND creator=?`, id, member);
      }
      await run("DELETE FROM review_settings WHERE project IN (SELECT id FROM projects WHERE workspace=? AND creator=?)", id, member);
      await run("DELETE FROM project_config WHERE member=? AND project IN (SELECT id FROM projects WHERE workspace=?)", member, id);
      await run(`DELETE FROM project_config WHERE member IN (SELECT ':task:' || id FROM machines WHERE workspace=? AND creator=?)`, id, member);
      await run("DELETE FROM invites WHERE workspace=?", id);
      await revokeArtifacts(connection, id);
      await revokeTaskAccess(connection, id);
      await revokeProjectKeys(connection, id);
    });
  }
  async function allowed(item, uid) {
    return item.creator === uid || item.audience === "workspace" ||
      (item.audience === "specific" && !!await one(`SELECT 1 FROM grants WHERE resource=? AND "user"=?`, item.id, uid));
  }
  async function share(w, uid, id, audience, users) {
    const item = await one("SELECT * FROM projects WHERE id=? AND workspace=?", id, w.id)
      ?? await one("SELECT * FROM machines WHERE id=? AND workspace=? AND state!='deleted' AND kind IN ('atom','task')", id, w.id)
      ?? await one("SELECT *, 'transcript' AS kind FROM transcripts WHERE id=? AND workspace=?", id, w.id);
    requireThat(item && item.creator === uid, "Only the creator can change access.", 403);
    requireThat(["private","specific","workspace"].includes(audience) && Array.isArray(users), "Choose who has access.");
    await atomic(async () => {
      await run("DELETE FROM grants WHERE resource=?", id);
      if (audience === "specific") {
        for (const user of new Set(users)) {
          requireThat(typeof user === "string" && await one(`SELECT 1 FROM members WHERE workspace=? AND "user"=?`, w.id, user), "Choose workspace members.");
          await run("INSERT INTO grants VALUES(?,?)", id, user);
        }
      }
      await run(item.kind === "transcript" ? "UPDATE transcripts SET audience=? WHERE id=?" : item.kind ? "UPDATE machines SET audience=? WHERE id=?" : "UPDATE projects SET audience=? WHERE id=?", audience, id);
      if (!item.kind) {
        await revokeArtifacts(connection, w.id);
        await revokeProjectKeys(connection, w.id);
      }
      if (item.kind !== "transcript") await revokeTaskAccess(connection, w.id);
    });
  }
  async function resources(workspace, uid, needsKey) {
    const grants = await all(`SELECT resource,"user" FROM grants WHERE resource IN
      (SELECT id FROM projects WHERE workspace=? UNION SELECT id FROM machines WHERE workspace=? UNION SELECT id FROM transcripts WHERE workspace=?)`, workspace, workspace, workspace);
    const labels = new Map((await all("SELECT resource,labels FROM task_labels WHERE workspace=?", workspace)).map(r => [r.resource, JSON.parse(r.labels)]));
    const visible = item => item.creator === uid || item.audience === "workspace" ||
      (item.audience === "specific" && grants.some(g => g.resource === item.id && g.user === uid));
    const decorate = item => ({ ...item, labels: labels.get(item.id), users: item.creator === uid
      ? grants.filter(g => g.resource === item.id).map(g => g.user) : [] });
    const projects = (await all(`SELECT p.*,d.name,d.branch,d.size,d.instructions,d.archived,d.updated,f.count AS "fileCount",f.updated AS "copyVersion",
      (SELECT MAX(version) FROM project_recipes WHERE project=p.id) AS "setupVersion" FROM projects p
      LEFT JOIN project_details d ON d.project=p.id LEFT JOIN project_copies f ON f.project=p.id WHERE p.workspace=?`, workspace)).filter(visible).map(decorate);
    const rows = await all(`SELECT id,name,project,kind,size,state,deadline,creator,audience,harness,"modelProvider" FROM machines
      WHERE workspace=? AND state!='deleted' AND kind IN ('atom','task') ORDER BY created DESC`, workspace);
    const machines = await Promise.all(rows.filter(m => visible(m) && (!m.project || projects.some(p => p.id === m.project)))
      .map(async m => ({ ...decorate(m), needsKey: await needsKey?.(m.creator, m.modelProvider) ?? false })));
    const transcripts = (await all("SELECT id,name,creator,audience,updated FROM transcripts WHERE workspace=? ORDER BY updated DESC", workspace)).filter(visible).map(decorate);
    return { projects, machines, transcripts };
  }
  async function overview(uid, needsKey) {
    const rows = await all(`SELECT w.* FROM workspaces w JOIN members m ON w.id=m.workspace WHERE m."user"=? ORDER BY w.rowid`, uid);
    return Promise.all(rows.map(async w => {
      const owner = w.owner === uid;
      const plan = active(w);
      const manager = owner || await admin(w.id, uid);
      const defaults = await all("SELECT member,audience FROM sharing_defaults WHERE workspace=? AND member IN ('',?)", w.id, uid);
      const sharing = member => defaults.find(row => row.member === member)?.audience;
      return {
        sources: plan ? await all("SELECT tracker,id,name FROM issue_sources WHERE workspace=?", w.id) : [],
        defaultSharing: sharing("") ?? "private", mySharing: sharing(uid) ?? "inherit",
        admin: manager, workflow: plan ? await workflow(connection, w.id) : undefined,
        invites: manager && plan ? await all("SELECT i.token AS id,i.expires,t.email FROM invites i LEFT JOIN invite_targets t ON i.token=t.token WHERE i.workspace=? AND i.expires>? ORDER BY i.expires", w.id, now()) : [],
        id: w.id, name: w.name, owner, plan: plan?.id ?? null, expires: w.expires,
        billing: owner && Boolean(w.subscription), ...(owner && w.customer && { portalAvailable: true }), ...await allowance(w),
        members: plan ? (await all(`SELECT u.id,u.name,u.email,u.id=? AS owner,d.joined,d.role FROM "user" u JOIN members m ON u.id=m."user"
          LEFT JOIN member_details d ON d.member=u.id AND d.workspace=m.workspace WHERE m.workspace=?`, w.owner, w.id)).map(m => ({ ...m, owner: !!m.owner })) : [],
        ...plan ? await resources(w.id, uid, needsKey) : { projects: [], machines: [] },
      };
    }));
  }
  return { ...connection, initializeSchema: true, initialize, admin, allowed, share, removeMember, create, join, access, paid, hasPlan, active, startCapacity, allowance, overview };
}
