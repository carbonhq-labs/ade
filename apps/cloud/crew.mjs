import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { canRun, field, now, Refusal, requireThat } from "./plans.mjs";
import { crewField, crewPrompt, drafts, result } from "./crewProtocol.mjs";

export const crewSchema = `
  CREATE TABLE IF NOT EXISTS crew_items(
    id TEXT PRIMARY KEY, parent TEXT NOT NULL REFERENCES machines ON DELETE CASCADE,
    position INTEGER NOT NULL, mode TEXT NOT NULL, state TEXT NOT NULL, machine TEXT,
    turn TEXT NOT NULL, updated INTEGER NOT NULL, content TEXT NOT NULL, UNIQUE(parent,position)
  );
  CREATE INDEX IF NOT EXISTS crew_pending ON crew_items(state,updated);
  CREATE INDEX IF NOT EXISTS crew_destination ON crew_items(machine);
  CREATE TABLE IF NOT EXISTS crew_requests(
    parent TEXT REFERENCES machines ON DELETE CASCADE, request TEXT NOT NULL, digest TEXT NOT NULL,
    PRIMARY KEY(parent,request)
  );`;

const mutable = ["Queued", "Waiting", "Decision"];
const ongoing = ["Starting", "Sending", "Running", "Revoked"];
const active = row => mutable.includes(row.state) || ongoing.includes(row.state);
const pending = "('Starting','Sending','Running','Revoked')";
const interrupted = "Delivery was interrupted. Check the destination before starting another task.";
const stale = "The account, machine rate or project setup changed. Review the plan again.";

export function crews(store, fleet, models, catalog, authSecret, activity) {
  const { one, run, all, atomic } = store;
  const key = hkdfSync("sha256", authSecret, "", "carbon/crew/v1", 32);
  const identity = hkdfSync("sha256", authSecret, "", "carbon/crew-request/v1", 32);
  function seal(id, parent, data) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(parent + ":" + id));
    const bytes = Buffer.concat([cipher.update(JSON.stringify(data)), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), bytes]).toString("base64");
  }
  function decode({ content, ...row }) {
    const bytes = Buffer.from(content, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(row.parent + ":" + row.id));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return { ...row, ...JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString()) };
  }
  const items = async parent => (await all("SELECT * FROM crew_items WHERE parent=? ORDER BY position", parent)).map(decode);
  const tasksOf = rows => rows.filter(r => r.mode === "writer" || r.mode === "reader");
  async function insert(parent, position, mode, state, data) {
    const id = randomUUID();
    await run(`INSERT INTO crew_items(id,parent,position,mode,state,machine,turn,updated,content) VALUES(?,?,?,?,?,?,?,?,?)`,
      id, parent, position, mode, state, mode === "writer" ? null : parent, randomUUID(), now(), seal(id, parent, data));
  }
  async function update(item, changes) {
    const { id, parent, position, mode, state, machine, turn, updated, ...data } = { ...item, ...changes };
    const saved = await atomic(async () => {
      const result = await run(`UPDATE crew_items SET state=?,machine=?,turn=?,updated=?,content=?
        WHERE id=? AND state=? AND turn=?`, state, machine, turn, now(), seal(id, parent, data), id, item.state, item.turn);
      const kind = { Decision: "crew_decision", Completed: "crew_completed", Failed: "crew_failed", Interrupted: "crew_failed" }[state];
      if (result.changes && kind && ["reader","writer"].includes(mode)) {
        await activity?.record(parent, kind, { source: `crew:${turn}:${state}` });
      }
      return result;
    });
    if (saved.changes) Object.assign(item, changes);
    return !!saved.changes;
  }
  async function destination(id, uid, workspace) {
    const m = await fleet.access(workspace, uid, id);
    requireThat(m.project && ["task","atom"].includes(m.kind) && !["deleted","deleting"].includes(m.state), "Choose a project machine.", 409);
    return m;
  }
  async function view(m, uid) {
    const rows = await items(m.id);
    const owner = uid === m.creator;
    const plan = rows.find(r => r.mode === "plan");
    const report = rows.find(r => r.mode === "report");
    const jobs = tasksOf(rows);
    const tasks = jobs.map(({ id, position, mode, state, title, dependsOn, prompt, paths, question, turn, answer, machine, report, error }) => ({
      id, position, mode, state, title, dependsOn,
      ...(owner && { prompt, paths, question: state === "Decision" ? question : undefined, answer,
        decisionId: state === "Decision" ? turn : undefined, machine: mode === "writer" ? machine : undefined, report, error }),
    }));
    const pin = jobs[0]?.pin;
    return { owner, tasks, busy: rows.some(active),
      ...(owner && { plan: plan && { state: plan.state, tasks: plan.tasks, error: plan.error },
        report: report && { state: report.state, error: report.error },
        writerWeight: pin?.writerWeight, writerSize: pin?.writerSize, readerModel: pin?.readerModel }) };
  }
  async function check(m, pin) {
    requireThat(m.creator === pin.owner && m.project === pin.project && m.session === pin.session, stale, 409);
    const versions = await models.versions(m.creator);
    requireThat(pin.model && versions[m.modelProvider] === pin.model && versions.github === pin.github, stale, 409);
    const project = await one(`SELECT d.archived,d.branch,(SELECT updated FROM project_copies WHERE project=p.id) AS copy,
      COALESCE((SELECT MAX(version) FROM project_recipes WHERE project=p.id),0) AS version
      FROM projects p LEFT JOIN project_details d ON d.project=p.id WHERE p.workspace=? AND p.id=?`, m.workspace, m.project);
    requireThat(project && !project.archived, stale, 409);
    const w = await store.access(m.workspace, m.creator);
    store.paid(w);
    const rate = (id, weight) => catalog.sizes.some(s => s.id === id && s.weight === weight && canRun(w.plan, s));
    requireThat(m.size === pin.size && m.weight === pin.weight && rate(pin.size, pin.weight), stale, 409);
    if (pin.writerSize) {
      requireThat(rate(pin.writerSize, pin.writerWeight) && project.version === pin.setup && project.copy === pin.copy &&
        (pin.setup !== 0 || (project.branch ?? "") === pin.branch), stale, 409);
    }
    await fleet.requireSettled(m.id);
    return w;
  }
  async function consent(m, data, tasks = []) {
    const c = data.consent;
    requireThat(c && typeof c === "object", "Confirm the account and machine rate first.", 409);
    const pin = { owner: m.creator, project: m.project, session: m.session, workspace: m.workspace,
      model: c.model, github: c.github, size: c.size, weight: c.weight };
    if (tasks.some(t => t.mode === "reader")) {
      pin.readerModel = crewField(data.readerModel, "reader model", 140);
      requireThat(/^[a-zA-Z0-9._:/-]+$/.test(pin.readerModel), "Check the reader model ID.");
    }
    if (tasks.some(t => t.mode === "writer")) {
      pin.writerSize = field(data.writerSize, "writer machine");
      pin.writerWeight = c.writerWeight;
      pin.setup = data.expectedSetup;
      pin.branch = data.expectedBranch ?? "";
      pin.copy = data.expectedCopy ?? null;
    }
    await check(m, pin);
    return pin;
  }
  async function mutate(action, m, data) {
    const rows = await items(m.id);
    const jobs = tasksOf(rows);
    if (action === "crewCancel" || action === "crewAnswer") {
      const task = jobs.find(t => t.id === data.task);
      requireThat(task, "Task unavailable.", 404);
      requireThat(task.state !== "Decision" || data.decisionId === task.turn, "This decision changed.", 409);
      if (action === "crewCancel") {
        requireThat(mutable.includes(task.state) && await update(task, { state: "Cancelled" }), "This task has already started.", 409);
      } else {
        requireThat(task.state === "Decision", "The question has already been answered.", 409);
        await consent(m, data);
        await check(m, task.pin);
        requireThat(task.mode !== "writer" || data.consent.writerWeight === task.pin.writerWeight, stale, 409);
        requireThat(await update(task, { state: "Queued", answer: crewField(data.answer, "answer", 2000),
          turn: randomUUID(), rounds: (task.rounds ?? 0) + 1 }), "This decision changed.", 409);
      }
      return;
    }
    requireThat(m.state === "running" && m.deadline > now(), "Resume the parent machine first.", 409);
    requireThat(!rows.some(active), "Finish the current crew first.", 409);
    requireThat(!await one(`SELECT 1 FROM crew_items WHERE machine=? AND mode='writer' AND state IN
      ('Starting','Sending','Running','Decision','Queued')`, m.id), "Finish the delegated task before starting a crew.", 409);
    if (action === "crewStart") {
      const tasks = drafts(data.tasks);
      const pin = await consent(m, data, tasks);
      await run("DELETE FROM crew_items WHERE parent=?", m.id);
      for (const [index, task] of tasks.entries()) {
        await insert(m.id, index + 1, task.mode, task.dependsOn.length ? "Waiting" : "Queued", { ...task, pin });
      }
      await activity?.record(m.id, "crew_started", { actor: m.creator });
    } else if (action === "crewPlan") {
      const pin = await consent(m, data);
      await run("DELETE FROM crew_items WHERE parent=? AND mode='plan'", m.id);
      await insert(m.id, 0, "plan", "Queued", { pin, goal: crewField(data.goal, "goal", 2000) });
    } else {
      requireThat(action === "crewReport", "Unknown crew action.");
      requireThat(jobs.some(j => j.state === "Completed") && !rows.some(r => r.mode === "report"),
        "No completed reports to send, or already submitted.", 409);
      requireThat(jobs[0].pin.session === m.session && Array.isArray(data.taskIds) && data.taskIds.length === jobs.length &&
        jobs.every((j, i) => j.id === data.taskIds[i]), "Review the current batch before sharing.", 409);
      await insert(m.id, 9, "report", "Queued", { pin: await consent(m, data) });
    }
  }
  async function dispatch(action, w, user, data) {
    requireThat(catalog.delegation, "Cloud delegation is unavailable.", 403);
    const id = field(data.id, "machine");
    const uid = user.id;
    return atomic(async () => {
      if (action !== "crewList") await store.access(w.id, uid, false, true);
      const m = await destination(id, uid, w.id);
      if (action !== "crewList") {
        requireThat(m.creator === uid, "Only the machine owner can direct the crew.", 403);
        const request = action === "crewCancel" ? "cancel:" + field(data.task, "task") : field(data.requestId, "request ID");
        const digest = createHmac("sha256", identity).update(JSON.stringify([action, data])).digest("hex");
        const prior = await one("SELECT digest FROM crew_requests WHERE parent=? AND request=?", id, request);
        requireThat(!prior || prior.digest === digest, "This request belongs to a different action.", 409);
        if (!prior) {
          await mutate(action, m, data);
          await run("INSERT INTO crew_requests VALUES(?,?,?)", id, request, digest);
        }
      }
      return view(m, uid);
    });
  }
  async function authorize(item) {
    const { pin } = item;
    const parent = await destination(item.parent, pin.owner, pin.workspace);
    const w = await check(parent, pin);
    const user = { id: pin.owner, name: "Carbon Crew" };
    let machine = parent;
    if (item.mode === "writer" && item.machine) {
      machine = await destination(item.machine, pin.owner, pin.workspace);
      requireThat(machine.creator === pin.owner && machine.kind === "task" && machine.project === parent.project &&
        machine.audience === "private" && machine.size === pin.writerSize && machine.modelProvider === parent.modelProvider &&
        (!item.session || machine.session === item.session), stale, 409);
      await fleet.requireSettled(machine.id);
    }
    return { parent, machine, w, user };
  }
  async function settle(item, text) {
    const reply = result(item.mode, text);
    requireThat(reply.state !== "Decision" || (item.rounds ?? 0) < 5, "Too many decisions.");
    if (item.mode === "reader" && item.answer && reply.state === "Decision") {
      reply.history = [...(item.history ?? []), { question: item.question, answer: item.answer }];
    }
    await update(item, { ...reply, error: undefined });
  }
  async function observe(item) {
    const machine = await one("SELECT state FROM machines WHERE id=?", item.machine);
    const revoked = item.state === "Revoked";
    if (!machine || machine.state === "deleted" || (revoked && machine.state === "stopped")) {
      return update(item, { state: revoked ? "Cancelled" : "Interrupted", error: interrupted });
    }
    if (machine.state !== "running") return;
    const { workspace, owner } = item.pin;
    let chat;
    try {
      chat = await fleet.crewObserve({ id: workspace }, { id: owner }, item.machine, item.turn);
    } catch {
      return;
    }
    if (revoked) {
      if (!chat.working && !chat.asks?.length) await update(item, { state: "Cancelled" });
      return;
    }
    const outcome = chat.crew?.[item.turn];
    if (!outcome) {
      if (!chat.working && !chat.asks?.length && now() - item.updated >= 120) {
        await update(item, { state: "Interrupted", error: interrupted });
      }
      return;
    }
    if (outcome.status === "interrupted" && (chat.working || chat.asks?.length)) return;
    if (outcome.status !== "success") return update(item, { state: "Failed", error: "The delegated turn did not succeed." });
    if (item.mode === "report") return update(item, { state: "Sent", error: undefined });
    await authorize(item);
    await settle(item, outcome.text);
    if (item.mode === "writer" && item.state === "Completed" && !chat.working) {
      await fleet.finishTask(workspace, owner, item.machine).catch(() => {});
    }
  }
  async function launch(item, jobs) {
    const { machine, parent, w, user } = await authorize(item);
    const fresh = item.mode === "writer" && !item.machine;
    if (!fresh && machine.state !== "running") return;
    if (!fresh && item.mode !== "reader") {
      const chat = await fleet.act(w, user, "read", { id: machine.id });
      if (chat.working || chat.asks?.length) return;
    }
    if (!await update(item, { state: "Starting" })) return;
    const prompt = crewPrompt(item, jobs);
    if (item.mode === "reader") {
      const text = await fleet.crewRead(parent, { model: item.pin.readerModel, prompt, paths: item.paths,
        previousDecisions: item.history }, () => authorize(item));
      await authorize(item);
      await settle(item, text);
      return;
    }
    const dispatching = async id => {
      await authorize(item);
      const saved = await update(item, id ? { machine: id } : { state: "Sending" });
      requireThat(saved, "Delegation changed.", 409);
    };
    if (fresh) {
      const child = await fleet.backgroundTask(w, user, {
        name: prompt, kind: "task", project: parent.project, audience: "private", size: item.pin.writerSize,
        expectedSetup: item.pin.setup, expectedCopy: item.pin.copy, harness: parent.harness, modelProvider: parent.modelProvider,
      }, dispatching);
      const created = await destination(child.id, user.id, w.id);
      await update(item, { state: "Running", machine: child.id, session: created.session });
    } else {
      await fleet.crewSend(w, user, { id: machine.id, prompt }, dispatching, item.turn);
      await update(item, { state: "Running" });
    }
  }
  async function processItem(row) {
    let item;
    try {
      item = decode(row);
      if (["Running","Revoked"].includes(item.state)) return await observe(item);
      const jobs = tasksOf(await items(item.parent));
      if (item.state === "Waiting") {
        const deps = item.dependsOn.map(n => jobs[n - 1]);
        if (deps.some(d => !active(d) && d.state !== "Completed")) {
          return await update(item, { state: "Blocked", error: "A prerequisite did not complete." });
        }
        if (!deps.every(d => d.state === "Completed")) return;
        if (!await update(item, { state: "Queued" })) return;
      }
      await launch(item, jobs);
    } catch (error) {
      if (!item) {
        await run("UPDATE crew_items SET state='Interrupted' WHERE id=? AND turn=?", row.id, row.turn);
        return;
      }
      const current = await one("SELECT * FROM crew_items WHERE id=? AND turn=?", row.id, row.turn);
      if (!current || !active(current) || current.state === "Revoked") return;
      item = decode(current);
      if (error.beforeDispatch && error.status === 409 && item.state === "Starting" && item.machine) {
        return update(item, { state: "Queued" });
      }
      if (error.status === 503 && ["Running","Queued"].includes(item.state)) return;
      if (item.state === "Sending") {
        await update(item, { state: "Running", error: "Delivery unconfirmed. Checking the recorded turn without resending." });
        return;
      }
      const lost = item.state === "Running" && error.status === 502;
      await update(item, { state: lost ? "Interrupted" : "Failed",
        error: lost ? interrupted : error instanceof Refusal && [403,409].includes(error.status) ? error.message :
          "Could not complete this step. Check the files, agent reply and machine." });
    }
  }
  let completing, provisioning;
  async function poll(running) {
    if (!catalog.delegation) return;
    if (running) await run(`DELETE FROM crew_items WHERE state IN ('Cancelled','Interrupted')
      AND parent IN (SELECT id FROM machines WHERE state='deleted')`);
    const rows = await all(`SELECT * FROM crew_items WHERE state ${running ? "IN ('Running','Revoked')" : "IN ('Waiting','Queued')"}
      ORDER BY updated,position`);
    for (let i = 0; i < rows.length; i += 4) {
      await Promise.all(rows.slice(i, i + 4).map(processItem));
    }
  }
  const complete = () => completing ??= poll(true).finally(() => { completing = null; });
  const provision = () => provisioning ??= poll(false).finally(() => { provisioning = null; });
  async function recover() {
    if (!catalog.delegation) return;
    await run("UPDATE crew_items SET state='Running' WHERE state='Sending'");
    await run("UPDATE crew_items SET state='Interrupted' WHERE state='Starting'");
  }
  async function pins(id) {
    const rows = await all(`SELECT * FROM crew_items WHERE machine=? AND state IN ${pending}`, id);
    return rows.map(row => row.state === "Revoked" ? {} : decode(row).pin);
  }
  async function revoke(workspace) {
    await run(`UPDATE crew_items SET state=CASE WHEN state IN ${pending} AND machine IS NOT NULL
      THEN 'Revoked' ELSE 'Cancelled' END WHERE state IN ('Queued','Waiting','Decision','Starting','Sending','Running')
      AND parent IN (SELECT m.id FROM machines m JOIN projects p ON m.project=p.id WHERE m.workspace=? AND
        (m.state='deleted' OR NOT EXISTS (SELECT 1 FROM members WHERE workspace=m.workspace AND "user"=m.creator)
        OR (p.creator!=m.creator AND p.audience!='workspace' AND NOT EXISTS
          (SELECT 1 FROM grants WHERE resource=p.id AND "user"=m.creator))))`, workspace);
  }
  async function share(workspace, id, audience) {
    if (audience !== "private") requireThat(!await one(`SELECT 1 FROM crew_items WHERE machine=? AND mode='writer' AND
      state IN ('Queued','Starting','Sending','Running','Decision','Revoked')`, id), "Finish the delegated task before sharing it.", 409);
    await revoke(workspace);
  }
  async function remove(m) {
    await run("DELETE FROM crew_requests WHERE parent=?", m.id);
    await run(`DELETE FROM crew_items WHERE parent=? AND (mode!='writer' OR machine IS NULL OR state NOT IN ${pending})`, m.id);
    await run("UPDATE crew_items SET state='Revoked' WHERE parent=?", m.id);
    await run(`UPDATE crew_items SET state='Interrupted' WHERE machine=? AND state IN
      ('Queued','Starting','Sending','Running','Decision','Revoked')`, m.id);
  }
  return { dispatch, recover, complete, provision, pins, share, revoke, remove, tick: async () => { await complete(); await provision(); } };
}
