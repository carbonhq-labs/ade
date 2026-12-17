import { randomUUID } from "node:crypto";
import { agents } from "./connections.mjs";
import { field, now, requireThat, sizes, canRun } from "./plans.mjs";

export const buildSchema = `
  CREATE TABLE IF NOT EXISTS project_builds(
    id TEXT PRIMARY KEY, project TEXT REFERENCES projects ON DELETE CASCADE, creator TEXT NOT NULL,
    request TEXT NOT NULL, version INTEGER NOT NULL, mode TEXT NOT NULL, state TEXT NOT NULL,
    size TEXT NOT NULL, harness TEXT NOT NULL, at INTEGER NOT NULL, due INTEGER NOT NULL,
    fingerprint TEXT NOT NULL, snapshot TEXT NOT NULL, heads TEXT NOT NULL, logs TEXT NOT NULL,
    UNIQUE(project,creator,request)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS building_setup ON project_builds(project,creator) WHERE state='building';
  CREATE INDEX IF NOT EXISTS setup_due ON project_builds(state,due);
  CREATE TABLE IF NOT EXISTS snapshot_cleanup(name TEXT PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS snapshot_cleanup_retry(
    name TEXT PRIMARY KEY REFERENCES snapshot_cleanup ON DELETE CASCADE, due INTEGER NOT NULL, attempts INTEGER NOT NULL
  );`;

export function setupBuilds(store, driver, recipes, enabled) {
  const { atomic, run, all, one } = store;
  const work = new Set();
  let cleaning;
  async function cleanup() {
    for (const { name, attempts } of await all(`SELECT c.name,COALESCE(r.attempts,0) AS attempts
      FROM snapshot_cleanup c LEFT JOIN snapshot_cleanup_retry r ON r.name=c.name
      WHERE r.due IS NULL OR r.due<=? ORDER BY COALESCE(r.due,0),c.name LIMIT 20`, now())) {
      try {
        await driver.removeSnapshot(name);
      } catch (error) {
        if (error.code !== "saved_snapshot_not_found") {
          const delay = Math.min(3600, 60 * 2 ** Math.min(attempts, 6));
          await run(`INSERT INTO snapshot_cleanup_retry VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET
            due=excluded.due,attempts=excluded.attempts`, name, now() + delay, attempts + 1);
          continue;
        }
      }
      await run("DELETE FROM snapshot_cleanup WHERE name=?", name);
    }
  }
  function sweep() {
    return cleaning ??= cleanup().finally(() => { cleaning = null; });
  }
  async function retire(where, ...args) {
    await run(`INSERT INTO snapshot_cleanup SELECT snapshot FROM project_builds WHERE ${where} AND state IN ('active','building')
      ON CONFLICT(name) DO NOTHING`, ...args);
    await run(`UPDATE project_builds SET state='stale' WHERE ${where} AND state IN ('active','building')`, ...args);
  }
  const active = (m, fingerprint) => enabled && driver.savedSnapshots !== false && one(`SELECT id,snapshot,heads FROM project_builds
    WHERE project=? AND creator=? AND fingerprint=? AND state='active' AND due>?`, m.project, m.creator, fingerprint, now());
  async function list(project, uid) {
    const rows = await all(`SELECT id,version,mode,state,size,harness,at,logs FROM project_builds
      WHERE project=? AND creator=? ORDER BY at DESC,id DESC LIMIT 20`, project, uid);
    return rows.map(row => ({ ...row, logs: JSON.parse(row.logs) }));
  }
  async function check(b) {
    const w = await store.access(b.workspace, b.creator);
    const plan = store.paid(w);
    const type = (driver.sizes ?? sizes).find(s => s.id === b.size);
    requireThat(type && canRun(plan.id, type), "Choose an available size.", 402);
    const p = await one(`SELECT p.*,d.archived,d.branch FROM projects p LEFT JOIN project_details d ON d.project=p.id
      WHERE p.workspace=? AND p.id=?`, b.workspace, b.project);
    requireThat(p && !p.archived && await store.allowed(p, b.creator), "Project unavailable.", 403);
    return p;
  }
  async function resolve(b, fleet) {
    const p = await check(b);
    const config = await fleet.recipe(b, p);
    requireThat(!config.files && config.version === b.version && (b.mode === "test" || config.snapshots),
      "Refresh setup or enable snapshots. Uploaded folders cannot be cached.", 409);
    const heads = await recipes.heads(p, b.creator, config.repositories);
    return { config, heads };
  }
  async function checkAllowance(b, plan) {
    if (await one(`SELECT 1 FROM project_builds WHERE project=? AND creator=? AND size=? AND harness=? AND state='active'`,
      b.project, b.creator, b.size, b.harness)) return;
    const { used } = await one(`SELECT COUNT(*) AS used FROM (
      SELECT DISTINCT b.project,b.creator,b.size,b.harness FROM project_builds b JOIN projects p ON p.id=b.project
      WHERE p.workspace=? AND b.mode='activate' AND b.state IN ('building','active')
    ) slots`, b.workspace);
    requireThat(Number(used) <= plan.savedSnapshots, "This workspace has reached its saved snapshot limit.", 402);
  }
  async function prepare(b, fleet, config, heads) {
    const logs = [];
    const log = async text => {
      logs.push(String(text).slice(0, 240));
      if (logs.length > 80) logs.shift();
      await run("UPDATE project_builds SET logs=? WHERE id=?", JSON.stringify(logs), b.id);
    };
    try {
      for (const build of ["bake", "verify"]) {
        await check(b);
        await log(build === "bake" ? "Building a clean snapshot." : "Restoring on a second machine.");
        await fleet.prepare(b, {
          build, version: b.version, repositories: config.repositories, heads, snapshot: b.snapshot,
          restore: build === "verify", variables: {}, servers: [], log,
        });
      }
      const current = await resolve(b, fleet);
      requireThat(JSON.stringify(heads) === JSON.stringify(current.heads), "Branches moved.", 409);
      await atomic(async () => {
        const plan = store.paid(await store.access(b.workspace, b.creator, false, true));
        const latest = await fleet.recipe(b, await check(b));
        requireThat(latest.fingerprint === config.fingerprint && (b.mode === "test" || latest.snapshots), "Setup changed.", 409);
        if (b.mode === "activate") {
          await checkAllowance(b, plan);
          await retire("project=? AND creator=? AND size=? AND harness=? AND id!=? AND state='active'",
            b.project, b.creator, b.size, b.harness, b.id);
        } else await run("INSERT INTO snapshot_cleanup VALUES(?) ON CONFLICT(name) DO NOTHING", b.snapshot);
        const state = b.mode === "activate" ? "active" : "verified";
        const result = await run("UPDATE project_builds SET state=?,due=? WHERE id=? AND state='building'", state, now() + 3600, b.id);
        requireThat(result.changes, "Build was revoked.", 409);
        await log(state === "active" ? "Restore verified. Snapshot active." : "Restore verified. Test did not change the active snapshot.");
      });
    } catch {
      await atomic(async () => {
        await log("Build or restore failed. Check access, setup and available minutes, then retry. No snapshot activated.");
        await run("UPDATE project_builds SET state='failed' WHERE id=? AND state='building'", b.id);
        await run("INSERT INTO snapshot_cleanup VALUES(?) ON CONFLICT(name) DO NOTHING", b.snapshot);
      });
    }
    await sweep();
  }
  async function start(w, uid, data, fleet) {
    requireThat(enabled, "Snapshot builds need a private Boat worker.", 503);
    const b = { id: randomUUID(), workspace: w.id, creator: uid, project: field(data.project, "project"),
      size: field(data.size, "size"), harness: field(data.harness, "agent"), version: data.version, mode: data.mode };
    const request = field(data.requestId, "request");
    requireThat(/^[a-f0-9-]{36}$/i.test(request) && ["test","activate"].includes(b.mode) && Object.hasOwn(agents, b.harness),
      "Check the build options.");
    const previous = () => one("SELECT id FROM project_builds WHERE project=? AND creator=? AND request=?", b.project, uid, request);
    await check(b);
    const existing = await previous();
    if (existing) return existing;
    requireThat(driver.savedSnapshots !== false && (!driver.checkSnapshots || await driver.checkSnapshots()),
      "This Boat account can’t save snapshots. Start a task with fresh setup instead.", 409);
    const { config, heads } = await resolve(b, fleet);
    b.snapshot = "carbon-" + b.id.replaceAll("-", "");
    const started = await atomic(async () => {
      const plan = store.paid(await store.access(w.id, uid, false, true));
      const result = await run(`INSERT INTO project_builds VALUES(?,?,?,?,?,?,'building',?,?,?,?,?,?,?,'[]') ON CONFLICT DO NOTHING`,
        b.id, b.project, uid, request, b.version, b.mode, b.size, b.harness, now(), now(), config.fingerprint, b.snapshot, JSON.stringify(heads));
      if (result.changes && b.mode === "activate") await checkAllowance(b, plan);
      return result.changes;
    });
    if (!started) {
      const retry = await previous();
      requireThat(retry, "A build is already running for this project.", 409);
      return retry;
    }
    const job = prepare(b, fleet, config, heads).catch(() => console.error("Setup build interrupted", b.id)).finally(() => work.delete(job));
    work.add(job);
    return { id: b.id };
  }
  async function tick(fleet) {
    if (!enabled) return;
    await recipes.tick();
    for (const b of await all(`SELECT b.*,p.workspace FROM project_builds b JOIN projects p ON p.id=b.project
      WHERE b.state='active' AND b.due<=? LIMIT 20`, now())) {
      try {
        const { config, heads } = await resolve(b, fleet);
        if (b.fingerprint === config.fingerprint && JSON.stringify(heads) === b.heads) {
          await run("UPDATE project_builds SET due=? WHERE id=?", now() + 3600, b.id);
          continue;
        }
      } catch (error) {
        if (![402,403,409].includes(error.status)) continue;
      }
      await atomic(() => retire("id=?", b.id));
    }
    await sweep();
  }
  async function recover() {
    if (!enabled) return;
    await atomic(async () => {
      await run("INSERT INTO snapshot_cleanup SELECT snapshot FROM project_builds WHERE state='building' ON CONFLICT(name) DO NOTHING");
      await run("UPDATE project_builds SET state='failed',logs=? WHERE state='building'", JSON.stringify(["Worker restarted. Retry the build."]));
    });
  }
  return { start, active, list, retire, tick, recover, close: () => Promise.all([...work]) };
}
