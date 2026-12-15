import { requireThat } from "./plans.mjs";
import { validateChanges } from "./taskChanges.mjs";

export const toolsSchema = `
  CREATE TABLE IF NOT EXISTS port_previews(
    id TEXT PRIMARY KEY, machine TEXT NOT NULL REFERENCES machines ON DELETE CASCADE,
    port INTEGER NOT NULL, shared INTEGER NOT NULL, UNIQUE(machine,port)
  );
  CREATE TABLE IF NOT EXISTS previous_sessions(
    machine TEXT NOT NULL REFERENCES machines ON DELETE CASCADE,
    session TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(machine,session)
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

export async function handoff(store, driver, m, action, data, verify, clock) {
  requireThat(m.kind === "task" && m.project && m.audience === "private" && driver.capture && driver.restore,
    "Use a private project task on a compatible machine.", 409);
  if (action === "handoffHistory") {
    const sessions = await store.all("SELECT session,created FROM previous_sessions WHERE machine=? ORDER BY created DESC", m.id);
    if (!data.session) return { sessions };
    requireThat(sessions.some(s => s.session === data.session), "Unknown conversation.", 404);
    const { messages } = await driver.chat({ ...m, session: data.session }, null);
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
  const session = await driver.restore(m, checkpoint);
  requireThat(typeof session === "string" && session.length > 0 && session !== m.session, "Check the restored conversation.", 502);
  await store.atomic(async () => {
    const saved = await store.run(`UPDATE machines SET session=? WHERE id=? AND session=? AND audience='private' AND state='running'`,
      session, m.id, m.session);
    requireThat(saved.changes, "The task changed. Check the machine before retrying.", 409);
    await store.run("INSERT INTO previous_sessions VALUES(?,?,?)", m.id, m.session, clock());
    await store.run("DELETE FROM port_previews WHERE machine=?", m.id);
  });
  return { session };
}
