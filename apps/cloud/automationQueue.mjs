import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { now, requireThat } from "./plans.mjs";

export const queueSchema = `
  CREATE TABLE IF NOT EXISTS schedule_policies(
    schedule TEXT PRIMARY KEY REFERENCES schedules ON DELETE CASCADE, creation TEXT UNIQUE,
    config TEXT NOT NULL, approval TEXT, signing TEXT, generation TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS schedule_events(
    id TEXT PRIMARY KEY REFERENCES schedule_runs ON DELETE CASCADE,
    schedule TEXT NOT NULL REFERENCES schedules ON DELETE CASCADE,
    delivery TEXT NOT NULL, source TEXT NOT NULL, context TEXT, received INTEGER NOT NULL,
    ready INTEGER NOT NULL, attempt INTEGER NOT NULL, deferrals INTEGER NOT NULL DEFAULT 0,
    reason TEXT, approval TEXT, UNIQUE(schedule,delivery)
  );
  CREATE INDEX IF NOT EXISTS automation_ready ON schedule_events(ready,received) WHERE context IS NOT NULL;
  CREATE INDEX IF NOT EXISTS automation_active ON schedule_runs(machine) WHERE finished IS NULL;`;

const waiting = "('Queued','Retrying')";
const active = "('Checking','Starting','Sending','Running','Failed')";

export function automationQueue(store, authSecret, { privateWorkflows, ingressOnly } = {}) {
  const { one, all, run, atomic } = store;
  const key = authSecret && hkdfSync("sha256", authSecret, "", "carbon/automation/v1", 32);
  function seal(id, text) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(id));
    const bytes = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), bytes]).toString("base64");
  }
  function open(id, encoded) {
    const bytes = Buffer.from(encoded, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(id));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
  }
  async function finish(id, state, reason = null) {
    await atomic(async () => {
      const result = await run("UPDATE schedule_runs SET state=?,finished=? WHERE id=? AND finished IS NULL", state, now(), id);
      if (result.changes) await run("UPDATE schedule_events SET context=NULL,approval=NULL,reason=? WHERE id=?", reason, id);
    });
  }
  async function cancel(schedule, reason) {
    await run(`UPDATE schedule_events SET context=NULL,reason=? WHERE schedule=? AND id IN
      (SELECT id FROM schedule_runs WHERE schedule=? AND state IN ('Queued','Retrying','Checking'))`, reason, schedule, schedule);
    await run(`UPDATE schedule_runs SET state='Cancelled',finished=? WHERE schedule=? AND state IN ('Queued','Retrying','Checking')`, now(), schedule);
  }
  async function recover() {
    await atomic(async () => {
      await run("UPDATE schedule_runs SET state='Queued' WHERE state='Checking' AND finished IS NULL");
      await run(`UPDATE schedule_runs SET state='Running' WHERE state='Sending' AND finished IS NULL AND machine IN
        (SELECT id FROM machines WHERE state='running' AND session IS NOT NULL)`);
      await run("UPDATE schedule_runs SET state='Interrupted',finished=? WHERE finished IS NULL AND state IN ('Starting','Sending')", now());
      await run(`UPDATE schedule_events SET context=NULL,approval=NULL WHERE (context IS NOT NULL OR approval IS NOT NULL)
        AND id IN (SELECT id FROM schedule_runs WHERE finished IS NOT NULL)`);
    });
  }
  async function capped(job, at) {
    const { n } = await one(`SELECT count(*) n FROM schedule_runs WHERE schedule=? AND started>=?
      AND state NOT IN ('Queued','Checking','Retrying','Skipped','Cancelled')`, job.id, at - at % 86400);
    return Number(n) >= job.cap;
  }
  async function busy(job) {
    if (job.atom && !ingressOnly) await one("SELECT id FROM machines WHERE id=?" + store.lock, job.atom);
    return !!await one(`SELECT 1 FROM schedule_runs WHERE (schedule=? OR machine=?) AND finished IS NULL
      AND state IN ${active} LIMIT 1`, job.id, job.atom);
  }
  const queued = async schedule => Number((await one(`SELECT count(*) n FROM schedule_runs
    WHERE schedule=? AND state IN ${waiting}`, schedule)).n);
  async function offer(job, policy, source, delivery, text = "") {
    const prior = await one("SELECT id FROM schedule_events WHERE schedule=? AND delivery=?", job.id, delivery);
    if (prior) return { status: "duplicate", id: prior.id };
    const at = now();
    const count = await queued(job.id);
    const reason = await capped(job, at) ? "Daily run limit reached." : count >= 32 ? "Queue full." :
      policy.concurrency === "skip" && (count || await busy(job)) ? "Already running." : null;
    const id = randomUUID();
    await run("INSERT INTO schedule_runs(id,schedule,started,finished,state) VALUES(?,?,?,?,?)",
      id, job.id, at, reason ? at : null, reason ? "Skipped" : "Queued");
    await run(`INSERT INTO schedule_events(id,schedule,delivery,source,context,received,ready,attempt,reason)
      VALUES(?,?,?,?,?,?,?,0,?)`, id, job.id, delivery, source, reason ? null : seal(id, text), at, at, reason);
    return { id, status: reason ? "skipped" : "accepted", reason };
  }
  let cursor;
  async function ready() {
    const until = cursor?.until ?? now();
    const rows = await all(`SELECT s.workspace,s.runner AS member,r.schedule,r.id,e.attempt,e.ready,r.rowid AS position FROM schedule_runs r
      JOIN schedule_events e ON r.id=e.id AND r.schedule=e.schedule JOIN schedules s ON s.id=r.schedule
      WHERE s.state='Active' AND r.state IN ${waiting} AND r.finished IS NULL AND e.ready<=? AND e.context IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM schedule_runs prior WHERE prior.schedule=r.schedule AND prior.finished IS NULL
        AND (prior.state IN ${active} OR (prior.state IN ${waiting} AND prior.rowid<r.rowid)))
      AND NOT EXISTS (SELECT 1 FROM schedule_runs a WHERE a.machine=s.atom AND a.finished IS NULL AND a.state IN ${active})
      ${cursor ? "AND (e.ready,r.rowid)>(?,?)" : ""}
      ORDER BY e.ready,r.rowid LIMIT 50`, until, ...cursor ? [cursor.ready, cursor.position] : []);
    const last = rows.at(-1);
    cursor = privateWorkflows && rows.length === 50 ? { until, ready: last.ready, position: last.position } : null;
    return rows.map(({ ready, position, ...entry }) => entry);
  }
  async function expire({ schedule, id, attempt }) {
    const pending = await one(`SELECT 1 FROM schedule_events e JOIN schedule_runs r ON r.id=e.id AND r.schedule=e.schedule
      WHERE e.id=? AND e.schedule=? AND e.attempt=? AND r.state IN ${waiting} AND r.finished IS NULL`, id, schedule, attempt);
    if (pending) await finish(id, "Cancelled", "The dispatch request expired or failed.");
  }
  async function claim(job, policy, id, attempt) {
    const event = await one(`SELECT e.* FROM schedule_events e JOIN schedule_runs r ON r.id=e.id
      WHERE e.id=? AND e.schedule=? AND r.schedule=e.schedule AND r.state IN ${waiting} AND r.finished IS NULL AND e.ready<=? AND NOT EXISTS
      (SELECT 1 FROM schedule_runs prior WHERE prior.schedule=r.schedule AND prior.state IN ${waiting} AND prior.rowid<r.rowid)`,
      id, job.id, now());
    if (!event || (attempt !== undefined && event.attempt !== attempt)) return;
    if (event.received + 86400 <= now()) return finish(id, "Skipped", "Queued event expired.");
    if (await capped(job, now())) return finish(id, "Skipped", "Daily run limit reached.");
    if (await busy(job)) {
      if (policy.concurrency === "skip") return finish(id, "Skipped", "Already running.");
      if (privateWorkflows) await run("UPDATE schedule_events SET attempt=attempt+1,deferrals=deferrals+1 WHERE id=?", id);
      return;
    }
    let text;
    try { text = open(id, event.context); }
    catch { return finish(id, "Cancelled", "The queued event could not be decrypted."); }
    await run("UPDATE schedule_runs SET machine=?,state='Checking' WHERE id=?", job.atom, id);
    await run("UPDATE schedule_events SET reason=NULL,attempt=attempt+1 WHERE id=?", id);
    return { ...event, text };
  }
  async function start(job, id, approval) {
    const at = now();
    requireThat(!await capped(job, at), "Daily run limit reached.", 409);
    const result = await run("UPDATE schedule_runs SET state='Starting',started=? WHERE id=? AND state='Checking'", at, id);
    requireThat(result.changes, "Automation cancelled.", 409);
    await run("UPDATE schedule_events SET approval=? WHERE id=?", approval ? JSON.stringify(approval) : null, id);
  }
  async function retry(event, policy, reason) {
    await atomic(async () => {
      const job = await one("SELECT state FROM schedules WHERE id=?" + store.lock, event.schedule);
      const current = await one("SELECT generation FROM schedule_policies WHERE schedule=?", event.schedule);
      if (job?.state !== "Active" || current?.generation !== policy.generation) {
        return finish(event.id, "Cancelled", "Automation paused or authorization changed.");
      }
      const retries = privateWorkflows ? event.attempt - event.deferrals : event.attempt;
      if (retries >= policy.retries) return finish(event.id, "Skipped", reason);
      const result = await run("UPDATE schedule_runs SET state='Retrying',machine=NULL WHERE id=? AND state IN ('Checking','Starting')", event.id);
      if (result.changes) await run("UPDATE schedule_events SET approval=NULL,reason=?,ready=? WHERE id=?",
        reason, now() + 15 * 2 ** retries, event.id);
    });
  }
  const history = schedule => all(`SELECT r.id,r.started,r.finished,r.state,e.source,e.reason,e.attempt
    FROM schedule_runs r LEFT JOIN schedule_events e ON e.id=r.id WHERE r.schedule=? ORDER BY r.rowid DESC LIMIT 20`, schedule);
  return { seal, open, finish, cancel, recover, offer, ready, expire, claim, start, retry, history, queued };
}
