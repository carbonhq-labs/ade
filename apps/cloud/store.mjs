import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { plans, requireThat } from "./plans.mjs";

export const secret = () => randomBytes(32).toString("base64url");
export const hash = value => createHash("sha256").update(value).digest("hex");
export const now = () => Math.floor(Date.now() / 1000);

export function open(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS workspaces(
      id TEXT PRIMARY KEY, name TEXT NOT NULL, owner TEXT REFERENCES user,
      customer TEXT UNIQUE, subscription TEXT UNIQUE, plan TEXT, period INTEGER, expires INTEGER,
      checkout TEXT
    );
    CREATE TABLE IF NOT EXISTS members(
      workspace TEXT REFERENCES workspaces, user TEXT REFERENCES user, PRIMARY KEY(workspace, user)
    );
    CREATE TABLE IF NOT EXISTS invites(
      token TEXT PRIMARY KEY, workspace TEXT REFERENCES workspaces, expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projects(
      id TEXT PRIMARY KEY, workspace TEXT REFERENCES workspaces, creator TEXT REFERENCES user,
      repo TEXT NOT NULL, audience TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS grants(
      resource TEXT NOT NULL, user TEXT REFERENCES user, PRIMARY KEY(resource,user)
    );
    CREATE TABLE IF NOT EXISTS machines(
      id TEXT PRIMARY KEY, workspace TEXT REFERENCES workspaces, creator TEXT REFERENCES user,
      name TEXT NOT NULL, project TEXT REFERENCES projects, audience TEXT NOT NULL, kind TEXT NOT NULL, size TEXT NOT NULL, weight INTEGER NOT NULL,
      state TEXT NOT NULL, provider TEXT, session TEXT, deadline INTEGER, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS usage(
      id INTEGER PRIMARY KEY, machine TEXT REFERENCES machines, workspace TEXT REFERENCES workspaces,
      period INTEGER, started INTEGER, end INTEGER, weight INTEGER
    );
    CREATE INDEX IF NOT EXISTS allowance ON usage(workspace, period);
    CREATE INDEX IF NOT EXISTS machine_workspace ON machines(workspace);
  `);
  const columns = db.prepare("PRAGMA table_info(machines)").all();
  if (!columns.some(c => c.name === "harness")) db.exec("ALTER TABLE machines ADD COLUMN harness TEXT NOT NULL DEFAULT 'claude_code'");
  if (!columns.some(c => c.name === "modelProvider")) db.exec("ALTER TABLE machines ADD COLUMN modelProvider TEXT NOT NULL DEFAULT 'anthropic'");
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  function atomic(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function access(id, uid, ownerOnly = false) {
    const w = one("SELECT w.* FROM workspaces w JOIN members m ON w.id=m.workspace WHERE w.id=? AND m.user=?", id, uid);
    requireThat(w && (!ownerOnly || w.owner === uid), "You don’t have access.", 403);
    return w;
  }
  function active(w) {
    return w.expires > now() && plans.find(p => p.id === w.plan);
  }
  function paid(w) {
    const plan = active(w);
    requireThat(plan, "Choose a paid plan to use this workspace.", 402);
    return plan;
  }
  function allowance(w) {
    const { used, reserved } = one(`SELECT
      coalesce(sum(max(0,min(end,?)-started)*weight),0) used,
      coalesce(sum((end-started)*weight),0) reserved
      FROM usage WHERE workspace=? AND period=?`, now(), w.id, w.period);
    return { used, reserved };
  }
  function create(name, owner) {
    const id = randomUUID();
    atomic(() => {
      run("INSERT INTO workspaces(id,name,owner) VALUES(?,?,?)", id, name, owner);
      run("INSERT INTO members VALUES(?,?)", id, owner);
    });
    return { id };
  }
  function join(code, uid) {
    return atomic(() => {
      const w = one("SELECT w.* FROM workspaces w JOIN invites i ON w.id=i.workspace WHERE token=? AND i.expires>?", hash(code), now());
      requireThat(w, "This invitation is invalid or has expired.", 404);
      paid(w);
      requireThat(!one("SELECT 1 FROM members WHERE workspace=? AND user=?", w.id, uid), "You already belong to this workspace.");
      run("INSERT INTO members VALUES(?,?)", w.id, uid);
      run("DELETE FROM invites WHERE token=?", hash(code));
      return { id: w.id };
    });
  }
  function removeMember(id, member) {
    atomic(() => {
      run("DELETE FROM members WHERE workspace=? AND user=?", id, member);
      for (const table of ["projects", "machines"]) {
        run(`DELETE FROM grants WHERE resource IN
          (SELECT id FROM ${table} WHERE workspace=? AND (creator=? OR ?=grants.user))`, id, member, member);
        run(`UPDATE ${table} SET audience='private' WHERE workspace=? AND creator=?`, id, member);
      }
      run("DELETE FROM invites WHERE workspace=?", id);
    });
  }
  function allowed(item, uid) {
    return item.creator === uid || item.audience === "workspace" ||
      (item.audience === "specific" && !!one("SELECT 1 FROM grants WHERE resource=? AND user=?", item.id, uid));
  }
  function share(w, uid, id, audience, users) {
    const item = one("SELECT * FROM projects WHERE id=? AND workspace=?", id, w.id)
      ?? one("SELECT * FROM machines WHERE id=? AND workspace=? AND kind='atom'", id, w.id);
    requireThat(item && item.creator === uid, "Only the creator can change access.", 403);
    requireThat(["private","specific","workspace"].includes(audience) && Array.isArray(users), "Choose who has access.");
    atomic(() => {
      run("DELETE FROM grants WHERE resource=?", id);
      if (audience === "specific") {
        for (const user of new Set(users)) {
          requireThat(typeof user === "string" && one("SELECT 1 FROM members WHERE workspace=? AND user=?", w.id, user), "Choose workspace members.");
          run("INSERT INTO grants VALUES(?,?)", id, user);
        }
      }
      run(item.kind ? "UPDATE machines SET audience=? WHERE id=?" : "UPDATE projects SET audience=? WHERE id=?", audience, id);
    });
  }
  function resources(workspace, uid, needsKey) {
    const visible = item => allowed(item, uid);
    const decorate = item => ({ ...item, users: item.creator === uid
      ? all("SELECT user FROM grants WHERE resource=?", item.id).map(g => g.user) : [] });
    const projects = all("SELECT * FROM projects WHERE workspace=?", workspace).filter(visible).map(decorate);
    const machines = all(`SELECT id,name,project,kind,size,state,deadline,creator,audience,harness,modelProvider FROM machines
      WHERE workspace=? AND state!='deleted' ORDER BY created DESC`, workspace)
      .filter(m => visible(m) && (!m.project || projects.some(p => p.id === m.project)))
      .map(m => ({ ...decorate(m), needsKey: needsKey?.(m.creator, m.modelProvider) ?? false }));
    return { projects, machines };
  }
  function overview(uid, needsKey) {
    return all("SELECT w.* FROM workspaces w JOIN members m ON w.id=m.workspace WHERE m.user=? ORDER BY w.rowid", uid).map(w => {
      const owner = w.owner === uid;
      const plan = active(w);
      return {
        id: w.id, name: w.name, owner, plan: plan?.id ?? null, expires: w.expires,
        billing: owner && Boolean(w.subscription), ...allowance(w),
        members: plan ? all("SELECT id,name,email FROM user JOIN members ON id=user WHERE workspace=?", w.id) : [],
        ...plan ? resources(w.id, uid, needsKey) : { projects: [], machines: [] },
      };
    });
  }
  return { db, one, all, run, atomic, allowed, share, removeMember, create, join, access, paid, active, allowance, overview, close: () => db.close() };
}
