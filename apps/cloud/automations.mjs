import { randomUUID } from "node:crypto";
import { field, requireThat, sizes, canRun } from "./plans.mjs";
import { now } from "./store.mjs";
import { agents } from "./connections.mjs";

export async function automations(store, fleet, catalog) {
  const { exec, all, one, run } = store;
  if (store.initializeSchema) await exec(`CREATE TABLE IF NOT EXISTS schedules(
    id TEXT PRIMARY KEY, workspace TEXT REFERENCES workspaces ON DELETE CASCADE,
    creator TEXT NOT NULL, runner TEXT NOT NULL, name TEXT NOT NULL, prompt TEXT NOT NULL,
    atom TEXT, size TEXT, harness TEXT, provider TEXT, interval INTEGER NOT NULL,
    cap INTEGER NOT NULL, state TEXT NOT NULL, due INTEGER NOT NULL${store.postgres ? ", rowid BIGSERIAL" : ""}
  );
  CREATE TABLE IF NOT EXISTS schedule_runs(
    id TEXT PRIMARY KEY, schedule TEXT REFERENCES schedules ON DELETE CASCADE,
    started INTEGER NOT NULL, finished INTEGER, machine TEXT, state TEXT NOT NULL${store.postgres ? ", rowid BIGSERIAL" : ""}
  );
  CREATE INDEX IF NOT EXISTS schedule_history ON schedule_runs(schedule,started);
  CREATE TABLE IF NOT EXISTS schedule_projects(
    schedule TEXT PRIMARY KEY REFERENCES schedules ON DELETE CASCADE,
    project TEXT NOT NULL REFERENCES projects ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS schedule_approvals(
    schedule TEXT PRIMARY KEY REFERENCES schedule_projects ON DELETE CASCADE, version INTEGER NOT NULL
  );
  UPDATE schedule_runs SET state='Interrupted',finished=${now()} WHERE finished IS NULL AND state='Starting';`);
  const finish = (id, state) => run("UPDATE schedule_runs SET state=?,finished=? WHERE id=? AND finished IS NULL", state, now(), id);
  const version = async id => (await one("SELECT COALESCE(MAX(version),0) AS version FROM project_recipes WHERE project=?", id)).version;
  async function approve(id, project, expected) {
    const current = await version(project);
    requireThat(expected === current, "Review the current project setup before enabling this automation.", 409);
    await run(`INSERT INTO schedule_approvals VALUES(?,?) ON CONFLICT(schedule) DO UPDATE SET version=excluded.version`, id, current);
  }
  async function pauseChanged(workspace) {
    if (!await one("SELECT 1 FROM schedule_projects LIMIT 1")) return;
    await run(`UPDATE schedules SET state='Paused' WHERE state='Active' ${workspace ? "AND workspace=?" : ""}
      AND id IN (SELECT p.schedule FROM schedule_projects p LEFT JOIN schedule_approvals a ON a.schedule=p.schedule
      WHERE a.version IS NULL OR a.version!=(SELECT COALESCE(MAX(version),0) FROM project_recipes WHERE project=p.project))`,
      ...workspace ? [workspace] : []);
  }
  async function participants(job) {
    const w = await store.access(job.workspace, job.creator);
    store.paid(w);
    await store.access(w.id, job.runner);
    const user = await one(`SELECT id,name FROM "user" WHERE id=?`, job.runner);
    const projectId = job.project ?? (job.id && (await one("SELECT project FROM schedule_projects WHERE schedule=?", job.id))?.project);
    if (projectId) {
      const p = await one("SELECT * FROM projects WHERE workspace=? AND id=?", w.id, projectId);
      requireThat(p && !job.atom && await store.allowed(p, job.creator) && await store.allowed(p, job.runner), "Project access changed.", 403);
    }
    const atom = job.atom && await one("SELECT * FROM machines WHERE workspace=? AND id=? AND kind='atom' AND state!='deleted'", w.id, job.atom);
    if (job.atom) {
      requireThat(atom && atom.creator === job.runner && await store.allowed(atom, job.creator), "Choose an Atom owned by the runner and shared with you.", 403);
      if (atom.project) {
        const project = await one("SELECT * FROM projects WHERE workspace=? AND id=?", w.id, atom.project);
        requireThat(project && await store.allowed(project, job.creator) && await store.allowed(project, job.runner), "Project access changed.", 403);
      }
    }
    return { w, user, atom, projectId };
  }
  async function launch(job, scheduled = false) {
    const at = now();
    requireThat(job.state === "Active", "This automation is not active.", 409);
    const claimed = await store.atomic(async () => {
      const current = await one("SELECT state FROM schedules WHERE id=?" + store.lock, job.id);
      requireThat(current?.state === "Active", "Automation paused.", 409);
      if (scheduled) {
        const result = await run("UPDATE schedules SET due=? WHERE id=? AND due=? AND state='Active'", at + job.interval, job.id, job.due);
        if (!result.changes) return;
      }
      const { w, user, atom, projectId } = await participants(job);
      const day = at - at % 86400;
      requireThat((await one("SELECT count(*) n FROM schedule_runs WHERE schedule=? AND started>=?", job.id, day)).n < job.cap,
        "Daily run limit reached.", 409);
      requireThat(!await one("SELECT id FROM schedule_runs WHERE schedule=? AND finished IS NULL", job.id), "Already running.", 409);
      if (atom) requireThat(!await one("SELECT id FROM schedule_runs WHERE machine=? AND finished IS NULL", atom.id), "Atom busy.", 409);
      const id = randomUUID();
      await run("INSERT INTO schedule_runs VALUES(?,?,?,NULL,?,'Starting')", id, job.id, at, job.atom);
      const expectedSetup = projectId && (await one("SELECT version FROM schedule_approvals WHERE schedule=?", job.id))?.version;
      if (projectId) requireThat(expectedSetup === await version(projectId), "Review the changed setup first.", 409);
      return { w, user, atom, id, projectId, expectedSetup };
    });
    if (!claimed) return;
    const { w, user, atom, id } = claimed;
    const prompt = job.prompt + "\n[Automation run " + id + "]";
    try {
      let machine = job.atom;
      if (atom) {
        if (atom.state === "stopped") await fleet.act(w, user, "resume", { id: machine });
        const chat = await fleet.act(w, user, "read", { id: machine });
        requireThat(!chat.working, "The Atom is already working.", 409);
        await participants(job);
        requireThat((await one("SELECT state FROM schedules WHERE id=?", job.id))?.state === "Active", "Automation paused.", 409);
        await fleet.act(w, user, "send", { id: machine, prompt });
      } else {
        const result = await fleet.act(w, user, "create", {
          name: prompt, kind: "task", project: claimed.projectId, expectedSetup: claimed.expectedSetup,
          size: job.size, harness: job.harness, modelProvider: job.provider,
        });
        machine = result.id;
      }
      await run("UPDATE schedule_runs SET machine=?,state='Running' WHERE id=? AND finished IS NULL", machine, id);
      return { id };
    } catch (e) {
      await finish(id, "Failed");
      throw e;
    }
  }
  async function complete() {
    const running = await all(`SELECT s.*,r.machine,r.id AS "runId" FROM schedules s JOIN schedule_runs r ON r.schedule=s.id
      WHERE r.finished IS NULL AND r.state='Running'`);
    await Promise.all(running.map(async job => {
      try {
        const { w, user } = await participants(job);
        const chat = await fleet.act(w, user, "read", { id: job.machine });
        const outcome = chat.outcomes?.[job.runId];
        if (!outcome) return;
        await finish(job.runId, outcome === "success" ? "Completed" : "Failed");
        if (!job.atom && !chat.working) await fleet.finishTask(w.id, user.id, job.machine);
      } catch {
        if (!await one("SELECT 1 FROM machines WHERE id=? AND state='running' AND deadline>?", job.machine, now())) await finish(job.runId, "Interrupted");
      }
    }));
  }
  async function provision() {
    await pauseChanged();
    for (const job of await all("SELECT * FROM schedules WHERE state='Active' AND due<=?", now())) {
      await launch(job, true).catch(() => {});
    }
  }
  async function dispatch(action, w, user, data) {
    const uid = user.id;
    if (action === "scheduleList" || action === "scheduleRun") await pauseChanged(w.id);
    if (action === "scheduleList") return Promise.all((await all(`SELECT s.*,p.project,a.version AS "setupVersion" FROM schedules s
      LEFT JOIN schedule_projects p ON p.schedule=s.id LEFT JOIN schedule_approvals a ON a.schedule=s.id
      WHERE s.workspace=? AND s.state!='Deleted' ORDER BY s.rowid DESC`, w.id))
      .map(async job => ({ ...job, history: await all("SELECT started,finished,state FROM schedule_runs WHERE schedule=? ORDER BY started DESC,rowid DESC LIMIT 20", job.id) })));
    if (action === "scheduleCreate") {
      const id = randomUUID();
      const runner = field(data.runner ?? uid, "runner");
      const atom = data.atom ? field(data.atom, "Atom") : null;
      const interval = data.interval;
      const cap = data.cap;
      requireThat(Number.isInteger(interval) && interval >= 900 && interval <= 604800, "Choose an interval of 15 minutes to 7 days.");
      requireThat(Number.isInteger(cap) && cap >= 1 && cap <= 96, "Choose a daily run limit of 1 to 96.");
      if (!atom) {
        requireThat((catalog.sizes ?? sizes).some(s => s.id === data.size && canRun(w.plan, s)), "Choose a machine size.");
        requireThat(typeof data.harness === "string" && Object.hasOwn(catalog.agents, data.harness) &&
          agents[data.harness].includes(data.provider), "Choose a supported connection.");
      }
      const project = data.project ? field(data.project, "project") : null;
      await store.atomic(async () => {
        await participants({ workspace: w.id, creator: uid, runner, atom, project });
        await run("INSERT INTO schedules VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)", id, w.id, uid, runner,
          field(data.name, "name"), field(data.prompt, "instructions", 12000), atom,
          atom ? null : data.size, atom ? null : data.harness, atom ? null : data.provider,
          interval, cap, runner === uid ? "Active" : "Pending", now() + interval);
        if (project) {
          await run("INSERT INTO schedule_projects VALUES(?,?)", id, project);
          if (runner === uid) await approve(id, project, data.expectedSetup);
        }
      });
      return { id };
    }
    const job = await one("SELECT * FROM schedules WHERE workspace=? AND id=? AND state!='Deleted'", w.id, field(data.id, "automation"));
    requireThat(job, "Automation unavailable.", 404);
    if (action === "scheduleRun") {
      requireThat(job.runner === uid, "Only the runner can spend their connection.", 403);
      return launch(job);
    }
    if (action === "scheduleEnable") {
      requireThat(job.runner === uid, "Only the runner can accept or resume.", 403);
      await store.atomic(async () => {
        const { projectId } = await participants(job);
        if (projectId) await approve(job.id, projectId, data.expectedSetup);
        await run("UPDATE schedules SET state='Active',due=? WHERE id=?", now() + job.interval, job.id);
      });
      return;
    }
    requireThat(["schedulePause", "scheduleDelete"].includes(action), "Unknown schedule action.");
    requireThat([job.creator, job.runner, w.owner].includes(uid), "No permission to change this automation.", 403);
    await run("UPDATE schedules SET state=? WHERE id=?", action === "schedulePause" ? "Paused" : "Deleted", job.id);
  }
  return { complete, provision, tick: async () => { await complete(); await provision(); }, dispatch };
}
