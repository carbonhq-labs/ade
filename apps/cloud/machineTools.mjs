import { randomUUID } from "node:crypto";
import { Refusal, requireThat } from "./plans.mjs";
import { validateChanges } from "./taskChanges.mjs";
import { resetTaskCursor } from "./taskActivity.mjs";

export const toolsSchema = `
  CREATE TABLE IF NOT EXISTS port_previews(
    id TEXT PRIMARY KEY, machine TEXT NOT NULL REFERENCES machines ON DELETE CASCADE,
    port INTEGER NOT NULL, shared INTEGER NOT NULL, UNIQUE(machine,port)
  );
  CREATE TABLE IF NOT EXISTS previous_sessions(
    machine TEXT NOT NULL REFERENCES machines ON DELETE CASCADE,
    session TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(machine,session)
  );
  CREATE TABLE IF NOT EXISTS pending_handoffs(
    machine TEXT PRIMARY KEY REFERENCES machines ON DELETE CASCADE,
    previous TEXT NOT NULL, operation TEXT NOT NULL UNIQUE, created INTEGER NOT NULL
  );`;

export function checkPort(port) {
  requireThat(Number.isInteger(port) && port >= 1024 && port <= 65535 && ![7317, 7412].includes(port),
    "Choose an application port from 1024 to 65535, excluding Carbon’s ports.");
}

function validate(checkpoint, m) {
  requireThat(/^[a-f0-9]{40}$/.test(checkpoint?.head) && checkpoint.harness === m.harness &&
    Array.isArray(checkpoint.history) && checkpoint.history.length &&
    checkpoint.history.every(e => ["user_message", "assistant_text"].includes(e?.payload?.type) && typeof e.payload.text === "string"),
  "Choose a settled conversation with the same agent and a Git checkout.", 409);
  validateChanges(checkpoint);
  return checkpoint;
}

const pending = "Handoff unconfirmed. Reconnect and refresh the conversation before continuing.";

export function pendingHandoff(store, id) {
  return store.one("SELECT * FROM pending_handoffs WHERE machine=?", id);
}

async function finish(store, intent, session) {
  const { machine, previous, operation, created } = intent;
  return store.atomic(async () => {
    const result = await store.run("DELETE FROM pending_handoffs WHERE machine=? AND operation=?", machine, operation);
    requireThat(result.changes, pending, 409);
    if (!session) return;
    const saved = await store.run(`UPDATE machines SET session=? WHERE id=? AND session=? AND audience='private' AND state='running'`,
      session, machine, previous);
    requireThat(saved.changes, pending, 409);
    await resetTaskCursor(store, machine, session);
    await store.run("INSERT INTO previous_sessions VALUES(?,?,?)", machine, previous, created);
    await store.run("DELETE FROM port_previews WHERE machine=?", machine);
    return session;
  });
}

export async function reconcileHandoff(store, driver, m, intent) {
  requireThat(m.state === "running" && intent.previous === m.session && driver.outcome, pending, 409);
  const applied = await driver.outcome(m, intent.operation).catch(() => null);
  requireThat(typeof applied === "boolean", pending, 409);
  return finish(store, intent, applied ? intent.operation : null);
}

export async function handoff(store, driver, m, action, data, verify, clock) {
  requireThat(m.kind === "task" && m.harness !== "pi" && m.project && m.audience === "private" && driver.capture && driver.restore,
    "Use a private project task on a compatible machine.", 409);
  if (action === "handoffHistory") {
    const sessions = await store.all("SELECT session,created FROM previous_sessions WHERE machine=? ORDER BY created DESC", m.id);
    if (!data.session) return { sessions };
    requireThat(sessions.some(s => s.session === data.session), "Unknown conversation.", 404);
    const prior = { ...m, session: data.session };
    if (driver.history) return driver.history(prior, data.before);
    const { messages } = await driver.chat(prior, null);
    return { messages };
  }
  const live = await driver.pulse(m);
  requireThat(!live.working && !live.waiting && !live.queued?.length &&
    !await store.one("SELECT 1 FROM pending_prompts WHERE machine=?", m.id),
  "Finish the turn and resolve pending messages before moving.", 409);
  if (action === "handoffCapture") return validate(await driver.capture(m), m);
  requireThat(data.expectedSession === m.session, "The conversation changed. Reopen handoff.", 409);
  const checkpoint = validate(data.checkpoint, m);
  await verify();
  const intent = { machine: m.id, previous: m.session, operation: randomUUID(), created: clock() };
  await store.run("INSERT INTO pending_handoffs VALUES(?,?,?,?)", m.id, m.session, intent.operation, intent.created);
  let session;
  try {
    session = await driver.restore(m, checkpoint, intent.operation);
    requireThat(typeof session === "string" && session.length > 0 && session !== m.session, pending, 502);
  } catch (error) {
    if (error.restoreRefused) {
      await finish(store, intent, null);
      throw error;
    }
    session = await reconcileHandoff(store, driver, m, intent);
    if (!session) throw new Refusal(409, "The checkpoint was not installed. Review the task and try again.");
    return { session };
  }
  await finish(store, intent, session);
  return { session };
}
