import { randomUUID } from "node:crypto";
import { now, field, requireThat, sizes, canRun } from "./plans.mjs";

export const settingsSchema = `
  CREATE TABLE IF NOT EXISTS member_details(
    workspace TEXT REFERENCES workspaces ON DELETE CASCADE, member TEXT NOT NULL, role TEXT NOT NULL, joined INTEGER,
    PRIMARY KEY(workspace,member)
  );
  CREATE TABLE IF NOT EXISTS invite_targets(
    token TEXT PRIMARY KEY REFERENCES invites ON DELETE CASCADE, email TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS workspace_log(
    id TEXT PRIMARY KEY, workspace TEXT REFERENCES workspaces ON DELETE CASCADE, actor TEXT NOT NULL, action TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS workspace_events ON workspace_log(workspace, created);
  CREATE TABLE IF NOT EXISTS project_copies(
    project TEXT PRIMARY KEY REFERENCES projects ON DELETE CASCADE, count INTEGER NOT NULL, updated TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS project_details(
    project TEXT PRIMARY KEY REFERENCES projects ON DELETE CASCADE, name TEXT NOT NULL, branch TEXT, size TEXT,
    instructions TEXT NOT NULL, archived INTEGER NOT NULL, updated INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS workflow(
    workspace TEXT PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE, prefix TEXT NOT NULL, states TEXT NOT NULL, labels TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS issue_details(
    workspace TEXT REFERENCES workspaces ON DELETE CASCADE, issue TEXT PRIMARY KEY, number INTEGER NOT NULL, labels TEXT NOT NULL,
    UNIQUE(workspace,number)
  );`;

export const initialWorkflow = { prefix: "ISS", states: ["Open", "In progress", "Done"], labels: [] };
export async function workflow(store, workspace) {
  const row = await store.one("SELECT * FROM workflow WHERE workspace=?", workspace);
  return row ? { prefix: row.prefix, states: JSON.parse(row.states), labels: JSON.parse(row.labels) } : initialWorkflow;
}

export async function setWorkflow(store, w, data) {
  const prefix = field(data.prefix, "issue prefix", 8).toUpperCase();
  requireThat(/^[A-Z]+$/.test(prefix), "Use up to eight letters.");
  function list(input) {
    requireThat(Array.isArray(input) && input.length <= 50, "Choose up to 50 entries.");
    const values = input.map(v => field(v, "name", 40));
    requireThat(new Set(values.map(v => v.toLowerCase())).size === values.length, "Use distinct names.");
    return values;
  }
  const states = list(data.states);
  const labels = list(data.labels);
  requireThat(states.length >= 2, "Include at least two states.");
  await store.atomic(async () => {
    await store.access(w.id, w.owner, true, true);
    for (const row of await store.all("SELECT DISTINCT state FROM shared_items WHERE workspace=? AND kind='issue'", w.id)) {
      requireThat(states.includes(row.state), "Move issues out of “" + row.state + "” before removing that state.", 409);
    }
    for (const row of await store.all("SELECT labels FROM issue_details WHERE workspace=?", w.id)) {
      requireThat(JSON.parse(row.labels).every(v => labels.includes(v)), "Remove this label from issues first.", 409);
    }
    await store.run(`INSERT INTO workflow VALUES(?,?,?,?) ON CONFLICT(workspace) DO UPDATE SET
      states=excluded.states,labels=excluded.labels,prefix=excluded.prefix`, w.id, prefix, JSON.stringify(states), JSON.stringify(labels));
  });
}

export async function projectSettings(store, w, uid, data, catalog) {
  const id = field(data.id, "project");
  const p = await store.one("SELECT * FROM projects WHERE workspace=? AND id=?", w.id, id);
  requireThat(p?.creator === uid, "Only the project creator can change these settings.", 403);
  const old = await store.one("SELECT * FROM project_details WHERE project=?", id);
  if (data.archived === true) {
    requireThat(!await store.one("SELECT 1 FROM machines WHERE project=? AND state NOT IN ('stopped','deleted')", id), "Stop this project’s machines first.", 409);
  }
  const name = field(data.name ?? old?.name ?? p.repo, "project name", 180);
  const branch = data.branch === undefined ? old?.branch ?? null : data.branch ? field(data.branch, "branch", 200) : null;
  if (old && branch !== old.branch) requireThat(!await store.one("SELECT 1 FROM project_recipes WHERE project=?", id),
    "Change the branch in project setup.", 409);
  requireThat(!branch || (/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(branch) && !branch.includes("..")), "Choose a branch name.");
  const size = data.size === undefined ? old?.size ?? null : data.size || null;
  requireThat(!data.size || (catalog.sizes ?? sizes).some(s => s.id === size && canRun(w.plan, s)), "Choose an available machine size.");
  const instructions = data.instructions ?? old?.instructions ?? "";
  requireThat(typeof instructions === "string" && instructions.length <= 8000 && !instructions.includes("\0"), "Use up to 8,000 characters for instructions.");
  const archived = data.archived === undefined ? old?.archived ?? 0 : Number(data.archived === true);
  await store.run(`INSERT INTO project_details VALUES(?,?,?,?,?,?,?) ON CONFLICT(project) DO UPDATE SET
    name=excluded.name,branch=excluded.branch,size=excluded.size,instructions=excluded.instructions,archived=excluded.archived,updated=excluded.updated`,
    id, name, branch, size, instructions, archived, now());
}

const actions = {
  previewCreate: "Created a private preview", previewShare: "Changed preview access", previewRevoke: "Revoked a preview",
  handoffCapture: "Captured a task checkpoint", handoffRestore: "Restored a task checkpoint",
  projectBuild: "Requested a setup build", projectSetup: "Changed project setup", taskVariable: "Changed a task variable",
  jobStart: "Requested a supervised job", jobCancel: "Requested job cancellation", keepAwake: "Changed machine keep-awake",
  deliveryPublish: "Published task changes", deliveryMerge: "Merged a task pull request",
  deliveryReply: "Replied to a task review", deliveryHold: "Changed task publishing hold",
  reviewSettings: "Updated automatic reviews", invite: "Created an invitation", revoke: "Revoked an invitation", join: "Joined the workspace", leave: "Left the workspace",
  remove: "Removed a member", role: "Changed a member role", rename: "Renamed the workspace", sharingDefault: "Changed the sharing default",
  issueSource: "Changed issue sources", workflow: "Updated issue settings", project: "Created a project",
  projectSettings: "Updated project settings", projectFiles: "Changed the uploaded project copy", projectConfig: "Changed project environment", share: "Changed access",
  create: "Started a machine", resume: "Resumed a machine", stop: "Stopped a machine", delete: "Deleted a machine",
  transcriptCreate: "Shared a local task", transcriptDelete: "Stopped sharing a local task",
  scheduleCreate: "Created an automation", scheduleDelete: "Deleted an automation", scheduleEnable: "Enabled an automation",
  scheduleRun: "Requested an automation run", schedulePause: "Paused an automation",
  crewPlan: "Requested a delegation plan", crewStart: "Approved delegated work", crewCancel: "Cancelled a delegated task",
  crewAnswer: "Answered a crew decision", crewReport: "Requested a crew report",
  artifactCreate: "Saved an artifact", artifactReplace: "Saved an artifact version", artifactRestore: "Restored an artifact version",
  artifactShare: "Changed artifact access", artifactDelete: "Deleted an artifact",
  artifactPurge: "Deleted artifacts whose authors lost access",
  apiKeyCreate: "Created an API key", apiKeyRevoke: "Revoked an API key",
  apiTaskCreate: "Started a task through the API", apiTaskReply: "Sent a reply through the API",
};
export async function recordActivity(store, action, actor, data, result) {
  if (action === "reviewSettings" && data.enabled === undefined) {
    if (data.run === undefined && data.finding === undefined) return;
    return store.run("INSERT INTO workspace_log VALUES(?,?,?,?,?)", randomUUID(), data.workspace, actor,
      data.finding ? "Triaged a review finding" : "Requested a pull request review", now());
  }
  if (!Object.hasOwn(actions, action) || (["projectConfig","projectSetup"].includes(action) && !data.edit)) return;
  await store.run("INSERT INTO workspace_log VALUES(?,?,?,?,?)", randomUUID(), action === "join" ? result.id : data.workspace,
    actor, actions[action], now());
}

export async function usageRows(store, w, uid) {
  const rows = await store.all(`SELECT u.started,u."end" AS until,u.weight,m.size,m.creator,m.kind
    FROM usage u JOIN machines m ON m.id=u.machine WHERE u.workspace=? AND u.period=? ORDER BY u.started DESC`, w.id, w.period);
  const at = now();
  return rows.filter(r => w.owner === uid || w.admin || r.creator === uid).map(({ until, ...row }) => ({
    ...row, seconds: Math.max(0, Math.min(at, until) - row.started),
  }));
}
