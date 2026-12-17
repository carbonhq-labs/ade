import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { canRun, field, now, requireThat, sizes } from "./plans.mjs";

export const leaseSchema = `
  CREATE TABLE IF NOT EXISTS machine_leases(
    machine TEXT PRIMARY KEY REFERENCES machines ON DELETE CASCADE,
    period INTEGER NOT NULL, heartbeat INTEGER NOT NULL, activity INTEGER NOT NULL, awake INTEGER,
    working INTEGER NOT NULL DEFAULT 0, waiting INTEGER NOT NULL DEFAULT 0, job INTEGER NOT NULL DEFAULT 0,
    active_since INTEGER, reason TEXT, extending INTEGER
  );
  CREATE TABLE IF NOT EXISTS pending_prompts(
    id TEXT PRIMARY KEY, machine TEXT REFERENCES machines ON DELETE CASCADE,
    queued TEXT, state TEXT NOT NULL, content TEXT NOT NULL, created INTEGER NOT NULL, task TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS prompts_by_machine ON pending_prompts(machine,created);`;

const windowSeconds = 1800;
const idleSeconds = 120;
const renewBefore = 180;
const hour = 3600;

export function leases(store, driver, authSecret, clock = now, workerGuard) {
  const { run, one, all, atomic } = store;
  const key = hkdfSync("sha256", authSecret, "", "carbon/leases/v1", 32);
  const read = id => one("SELECT * FROM machine_leases WHERE machine=?", id);
  const token = id => createHmac("sha256", key).update("gateway:" + id).digest("base64url");

  async function annotate(workspaces, uid) {
    const rows = await all(`SELECT l.* FROM machine_leases l JOIN machines m ON m.id=l.machine
      JOIN members p ON p.workspace=m.workspace WHERE p."user"=? AND m.state!='deleted'`, uid);
    const byMachine = new Map(rows.map(l => [l.machine, l]));
    for (const w of workspaces) for (const m of w.machines) {
      const l = byMachine.get(m.id);
      if (l) m.lease = {
        heartbeat: l.heartbeat, activity: l.activity, awakeUntil: l.awake, deadline: m.deadline, reason: l.reason,
        working: !!l.working, waiting: !!l.waiting, job: !!l.job,
      };
    }
  }

  function eligible(plan, m) {
    const size = (driver.sizes ?? sizes).find(s => s.id === m.size);
    requireThat(size && size.available !== false, "This size is unavailable on the current fleet.", 409);
    requireThat(canRun(plan.id, size) && size.weight === m.weight, "Upgrade your plan for this size.", 402);
  }
  async function available(w, m) {
    const plan = store.paid(w);
    eligible(plan, m);
    return Math.floor((plan.minutes * 60 - (await store.allowance(w)).reserved) / m.weight);
  }
  const limit = w => driver.requiresVerifiedLease ? Math.min(w.expires, w.verifiedUntil, driver.operatingUntil ?? Infinity) : w.expires;
  async function confirm(w, m, l) {
    if (!driver.requiresVerifiedLease) return;
    const at = clock();
    const deadline = l?.extending ?? m.deadline;
    const rows = await all(`SELECT workspace,period,started,"end",weight FROM usage
      WHERE machine=? AND "end">? LIMIT 2`, m.id, at);
    const [r] = rows;
    requireThat(l && l.period === w.period && Number.isSafeInteger(m.deadline) &&
      (l.extending == null || l.extending > m.deadline) && deadline > at && deadline <= Math.min(limit(w), at + windowSeconds) &&
      rows.length === 1 && r.workspace === w.id && r.period === w.period && r.weight === m.weight &&
      Number.isSafeInteger(r.started) && r.started <= at && r.end === deadline, "Unconfirmed machine reservation.", 409);
  }
  async function reserve(w, m) {
    const at = clock();
    const duration = Math.min(windowSeconds, limit(w) - at, await available(w, m));
    requireThat(duration >= 60, "Less than one minute available. Stop another machine or wait for renewal.", 402);
    if (workerGuard || driver.meteredStarts) {
      requireThat(await store.startCapacity(w, at), "Workspace start limit reached. Wait or stop another machine.", 429);
    }
    const deadline = at + duration;
    await run(`INSERT INTO usage(machine,workspace,period,started,"end",weight) VALUES(?,?,?,?,?,?)`,
      m.id, w.id, w.period, at, deadline, m.weight);
    await run(`INSERT INTO machine_leases(machine,period,heartbeat,activity) VALUES(?,?,?,?)
      ON CONFLICT(machine) DO UPDATE SET period=excluded.period,heartbeat=excluded.heartbeat,activity=excluded.activity,
      working=0,waiting=0,job=0,active_since=NULL,awake=NULL,extending=NULL,reason=NULL`, m.id, w.period, at, at);
    await run("UPDATE machines SET state='starting',deadline=? WHERE id=?", deadline, m.id);
    return deadline;
  }
  async function renew(m) {
    const next = await atomic(async () => {
      const w = await store.access(m.workspace, m.creator, false, true);
      const l = await read(m.id);
      const current = await one("SELECT state FROM machines WHERE id=?" + store.lock, m.id);
      requireThat(["starting","running"].includes(current?.state), "Reservation cancelled.", 409);
      requireThat(l.period === w.period && (l.extending ?? m.deadline) > clock(), "Reservation expired.", 409);
      await confirm(w, m, l);
      if (l.extending) {
        requireThat(l.extending <= limit(w) && await available(w, m) >= 0, "Reservation no longer available.", 402);
        return l.extending;
      }
      const deadline = Math.min(clock() + windowSeconds, limit(w), m.deadline + await available(w, m));
      if (deadline <= m.deadline) return;
      const result = await run(`UPDATE usage SET "end"=? WHERE machine=? AND period=? AND "end"=? AND started<?`,
        deadline, m.id, w.period, m.deadline, m.deadline);
      requireThat(result.changes === 1, "Reservation changed.", 409);
      await run("UPDATE machine_leases SET extending=? WHERE machine=?", deadline, m.id);
      return deadline;
    });
    if (!next) return;
    await driver.renew(m, next);
    await atomic(async () => {
      await workerGuard?.();
      const result = await run("UPDATE machines SET deadline=? WHERE id=? AND state IN ('running','starting') AND deadline=?", next, m.id, m.deadline);
      requireThat(result.changes, "Machine stopped during renewal.", 409);
      await run("UPDATE machine_leases SET extending=NULL WHERE machine=?", m.id);
    });
    m.deadline = next;
  }
  async function release(m, reason, remove, expired) {
    const at = clock();
    await run(`UPDATE usage SET "end"=? WHERE machine=? AND "end">?`, at, m.id, at);
    if (m.deadline && Number.isSafeInteger(expired) && expired < at) {
      await run(`UPDATE usage SET "end"=? WHERE id=(SELECT id FROM usage WHERE machine=? ORDER BY started DESC,id DESC LIMIT 1)
        AND started<=? AND "end">?`, expired, m.id, expired, expired);
    }
    if (remove) {
      await run("DELETE FROM pending_prompts WHERE machine=?", m.id);
      await run("DELETE FROM machine_leases WHERE machine=?", m.id);
      return;
    }
    await run(`UPDATE machine_leases SET reason=?,heartbeat=?,awake=NULL,active_since=NULL,extending=NULL,
      working=0,waiting=0,job=0 WHERE machine=?`, reason, at, m.id);
    await run("UPDATE pending_prompts SET state='interrupted' WHERE machine=? AND state='queued'", m.id);
  }
  async function touch(id) {
    await run("UPDATE machine_leases SET activity=? WHERE machine=?", clock(), id);
  }
  async function keepAwake(m, enabled) {
    requireThat(typeof enabled === "boolean", "Choose whether to keep this machine awake.");
    await atomic(async () => {
      const w = await store.access(m.workspace, m.creator, false, true);
      const until = enabled ? Math.min(clock() + 4 * hour, w.expires, m.deadline + Math.max(0, await available(w, m))) : null;
      await run("UPDATE machine_leases SET awake=?,activity=? WHERE machine=?", until, clock(), m.id);
    });
  }
  async function journal(id, text, task) {
    const prompt = randomUUID();
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([id, prompt, task])));
    const body = Buffer.concat([cipher.update(text), cipher.final()]);
    const content = Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64");
    await run("INSERT INTO pending_prompts VALUES(?,?,NULL,'uncertain',?,?,?)", prompt, id, content, clock(), task);
    return prompt;
  }
  async function accepted(prompt, queuedId) {
    if (queuedId) await run("UPDATE pending_prompts SET state='queued',queued=? WHERE id=?", queuedId, prompt);
    else await run("DELETE FROM pending_prompts WHERE id=?", prompt);
  }
  async function pending(id, task) {
    const rows = await all("SELECT * FROM pending_prompts WHERE machine=? AND task=? ORDER BY created,id", id, task);
    return { prompts: rows.map(row => {
      const bytes = Buffer.from(row.content, "base64");
      const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(JSON.stringify([id, row.id, task])));
      cipher.setAuthTag(bytes.subarray(12, 28));
      const text = Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
      return { id: row.id, state: row.state, text };
    }) };
  }
  async function dismiss(id, prompt) {
    await run("DELETE FROM pending_prompts WHERE machine=? AND id=? AND state!='queued'", id, field(prompt, "prompt"));
  }
  async function restoreQueue(m) {
    if (!driver.pulse || !await one("SELECT 1 FROM pending_prompts WHERE machine=? AND state='interrupted'", m.id)) return;
    for (const q of (await driver.pulse(m)).queued ?? []) {
      await run("UPDATE pending_prompts SET state='queued' WHERE machine=? AND queued=? AND state='interrupted'", m.id, q.id);
    }
  }
  async function heartbeat(m, l, pulse, job, pendingCompletion) {
    const at = clock();
    const active = !!pulse.working || !!pulse.waiting;
    const since = active ? l.active_since ?? at : null;
    const observed = active || job || l.working || l.waiting || l.job ? at : l.activity;
    if (Array.isArray(pulse.queued)) {
      const live = new Set(pulse.queued.map(q => q.id));
      for (const row of await all("SELECT id,queued FROM pending_prompts WHERE machine=? AND state='queued'", m.id)) {
        if (!live.has(row.queued)) await run("DELETE FROM pending_prompts WHERE id=?", row.id);
      }
    }
    const { activity } = await one(`UPDATE machine_leases SET heartbeat=?,activity=CASE WHEN activity>? THEN activity ELSE ? END,
      active_since=?,working=?,waiting=?,job=?,reason=NULL WHERE machine=? RETURNING activity`,
      at, observed, observed, since, Number(!!pulse.working), Number(!!pulse.waiting), Number(job), m.id);
    if (active && at - since >= 6 * hour) return "The agent reached the six-hour limit. Review the conversation before continuing.";
    if (!active && !job && !(l.awake > at) && at - activity >= idleSeconds) {
      if (!pendingCompletion) return "Asleep after two minutes of inactivity.";
      if (at - activity >= 300) return "Cloud could not record the result. Check the conversation before retrying.";
    }
    if (driver.renew && m.deadline - at <= renewBefore) await renew(m);
  }
  return { read, token, annotate, available, confirm, reserve, renew, release, touch, keepAwake, journal, accepted, pending, dismiss, restoreQueue, heartbeat };
}
