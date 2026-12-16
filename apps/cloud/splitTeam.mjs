import { randomUUID } from "node:crypto";
import { canRun, field, now, requireThat } from "./plans.mjs";

export const teamSchema = `
  ALTER TABLE machines ADD COLUMN IF NOT EXISTS handoff_revision INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE IF NOT EXISTS hosted_holds(
    job TEXT PRIMARY KEY REFERENCES dispatch_jobs ON DELETE CASCADE, machine TEXT NOT NULL REFERENCES machines ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS hosted_hold_target ON hosted_holds(machine);
  CREATE TABLE IF NOT EXISTS hosted_handoffs(
    machine TEXT PRIMARY KEY REFERENCES machines ON DELETE CASCADE, grant_id TEXT UNIQUE NOT NULL,
    recipient TEXT NOT NULL REFERENCES "user" ON DELETE CASCADE, model TEXT NOT NULL, github TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS hosted_recipient ON hosted_handoffs(recipient);
  CREATE TABLE IF NOT EXISTS hosted_work(
    job TEXT PRIMARY KEY REFERENCES dispatch_jobs ON DELETE CASCADE, machine TEXT NOT NULL REFERENCES machines ON DELETE CASCADE,
    grant_id TEXT, action TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS hosted_work_scope ON hosted_work(machine,action,created);`;

const privateTask = `FROM machines m JOIN projects p ON p.id=m.project AND p.workspace=m.workspace AND p.creator=m.creator
  JOIN project_details d ON d.project=p.id JOIN workspaces w ON w.id=m.workspace AND w.owner=m.creator
  WHERE m.kind='task' AND m.audience='private' AND p.audience='private' AND d.archived=0 AND m.state NOT IN ('deleted','deleting')`;

export function teamAccess(app) {
  const { store } = app;
  const { one, all, run } = store;
  const shared = id => one("SELECT grant_id FROM hosted_handoffs WHERE machine=?", id);
  async function task(workspace, uid, id, ownerOnly = false) {
    const m = await one(`SELECT m.* ${privateTask} AND m.workspace=? AND m.id=?`, workspace, id);
    requireThat(m, "Private task unavailable.", 403);
    if (m.creator !== uid) {
      const grant = !ownerOnly && await one("SELECT grant_id FROM hosted_handoffs WHERE machine=? AND recipient=?", id, uid);
      requireThat(grant, "This task is no longer shared with you.", 403);
      m.handoffGrant = grant.grant_id;
      await app.verified(uid);
    }
    const w = await store.access(workspace, m.creator, true);
    const { verifiedUntil } = await app.verify(w, m.creator);
    return { w, m, verifiedUntil };
  }
  async function revoke(workspace, uid, { id, grant }) {
    return store.atomic(async () => {
      await store.access(workspace, uid, true, true);
      const result = await run(`DELETE FROM hosted_handoffs WHERE machine=? AND grant_id=?
        AND machine IN (SELECT id FROM machines WHERE workspace=? AND creator=?)`,
        field(id, "task"), field(grant, "grant"), workspace, uid);
      requireThat(result.changes, "Refresh task access.", 409);
      return {};
    });
  }
  async function overview(workspaces, uid) {
    for (const w of workspaces) {
      if (!w.owner) continue;
      if (!w.plan) {
        w.handoffs = await all(`SELECT m.id,h.grant_id AS "grant",u.email FROM hosted_handoffs h
          JOIN machines m ON m.id=h.machine JOIN "user" u ON u.id=h.recipient
          WHERE m.workspace=? AND m.creator=? ORDER BY m.id`, w.id, uid);
        continue;
      }
      const rows = await all(`SELECT m.id,m.handoff_revision,t.pr,t.status,t.held,t.machine,h.grant_id,u.email FROM machines m
        LEFT JOIN task_delivery t ON t.machine=m.id LEFT JOIN hosted_handoffs h ON h.machine=m.id
        LEFT JOIN "user" u ON h.recipient=u.id WHERE m.workspace=? AND m.creator=? AND m.kind='task'`, w.id, uid);
      const info = new Map(rows.map(row => [row.id, row]));
      for (const m of w.machines) {
        const row = info.get(m.id);
        if (row) m.accessRevision = row.handoff_revision;
        if (row?.grant_id) m.handoff = { grant: row.grant_id, email: row.email };
        if (row?.machine && !m.handoff) m.publishable = true;
        if (row?.pr) m.pull = { number: row.pr, status: row.held ? "On hold" : row.status };
      }
    }
    const tasks = await all(`SELECT m.id,m.workspace,m.creator,m.project,m.name,m.kind,m.size,m.weight,m.state,
      m.deadline,m.harness,m."modelProvider",m.audience,p.repo,d.branch,h.grant_id
      FROM hosted_handoffs h JOIN machines m ON m.id=h.machine JOIN projects p ON p.id=m.project
      JOIN project_details d ON d.project=p.id WHERE h.recipient=?`, uid);
    for (const { repo, branch, grant_id, ...m } of tasks) {
      try {
        const { w, verifiedUntil } = await task(m.workspace, uid, m.id);
        let view = workspaces.find(row => row.id === w.id);
        if (!view) {
          view = { id: w.id, name: w.name, owner: false, admin: false, plan: null, expires: null, verifiedUntil,
            billing: false, members: [], projects: [], machines: [], sources: [], invites: [], used: 0, reserved: 0 };
          workspaces.push(view);
        }
        if (!view.projects.some(p => p.id === m.project)) view.projects.push({ id: m.project, repo, name: repo, branch,
          creator: m.creator, audience: "private", users: [] });
        view.machines.push({ ...m, users: [], handoff: { grant: grant_id } });
      } catch (error) {
        if (![402,403].includes(error.status)) throw error;
      }
    }
  }
  return { task, shared, revoke, overview };
}

export function teamCommands({ app, store, fleet, models, driver }) {
  const { one, run } = store;
  const { task } = app.team;
  async function access(workspace, uid, id, ownerOnly) {
    const { m } = await task(workspace, uid, id, ownerOnly);
    const current = await fleet.access(workspace, m.creator, id, true);
    return { ...current, handoffGrant: m.handoffGrant };
  }
  async function dispatch(action, w, member, data, check) {
    const id = field(data.id, "task");
    const m = await access(w.id, member, id, action !== "teamReply");
    const rate = driver.sizes.find(s => s.id === m.size);
    if (action === "taskStop") return fleet.act(w, { id: member }, "stop", { id });
    requireThat(rate && rate.weight === m.weight && canRun(w.plan, rate), "Machine rate unavailable.", 409);
    if (action === "teamReply") {
      const prompt = field(data.prompt, "message", 16000);
      const grant = await one(`SELECT model,github FROM hosted_handoffs WHERE machine=? AND grant_id=? AND recipient=?`,
        id, field(data.grant, "grant"), member);
      requireThat(grant && m.handoffGrant === data.grant, "The handoff changed.", 403);
      async function current() {
        await check();
        const versions = await models.versions(m.creator);
        requireThat(versions[m.modelProvider] === grant.model && versions.github === grant.github,
          "The owner must renew this handoff.", 409);
      }
      const actor = await one(`SELECT name FROM "user" WHERE id=?`, member);
      await fleet.apiReply(w, { id: m.creator, name: `Teammate: ${actor.name}` }, { id, prompt }, {
        actor: member, check: current,
        async admit() {
          await current();
          const at = now();
          const { n } = await one("SELECT COUNT(*) AS n FROM hosted_work WHERE machine=? AND action='teamReply' AND created>=?",
            id, at - at % 86400);
          requireThat(Number(n) <= 100, "Daily teammate message limit reached.", 429);
          await run("INSERT INTO api_pins VALUES(?,?,?) ON CONFLICT DO NOTHING", id, grant.model, grant.github);
          const pin = await one("SELECT model,github FROM api_pins WHERE machine=?", id);
          requireThat(pin.model === grant.model && pin.github === grant.github, "Wait for previous work to settle.", 409);
        },
        accept: (machine, chat) => app.chats.save(machine, chat),
      });
      return {};
    }
    requireThat(data.confirm === true && data.size === m.size && data.weight === m.weight, "Confirm the machine rate.", 409);
    if (action === "taskResume") {
      return fleet.apiResume(w, { id: member }, id, { admit: check, check, release: async () => {} });
    }
    requireThat(action === "teamGrant", "Unknown command.");
    requireThat(Number.isSafeInteger(data.accessRevision) && (await run(`UPDATE machines SET handoff_revision=handoff_revision+1
      WHERE id=? AND handoff_revision=?`, id, data.accessRevision)).changes, "Refresh the task before sharing.", 409);
    const email = field(data.email, "verified email", 254).toLowerCase();
    const recipient = await one(`SELECT id FROM "user" WHERE email=? AND "emailVerified"=true`, email);
    requireThat(recipient && recipient.id !== member, "Use another verified Carbon account.", 409);
    const versions = await models.versions(member);
    requireThat(versions[m.modelProvider] && versions.github, "Connect the owner's accounts first.", 409);
    const grant = randomUUID();
    const added = await run("INSERT INTO hosted_handoffs VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING",
      id, grant, recipient.id, versions[m.modelProvider], versions.github);
    requireThat(added.changes, "Revoke current access first.", 409);
    await run("UPDATE task_delivery SET held=1, revision=revision+1 WHERE machine=?", id);
    return { grant };
  }
  return { access, dispatch };
}
