import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { field, now, requireThat } from "./plans.mjs";

export const dispatchSchema = `
  CREATE TABLE IF NOT EXISTS dispatch_lock(
    id INTEGER PRIMARY KEY CHECK(id=1), position INTEGER NOT NULL
  );
  INSERT INTO dispatch_lock VALUES(1,0) ON CONFLICT DO NOTHING;
  CREATE TABLE IF NOT EXISTS dispatch_jobs(
    id TEXT PRIMARY KEY, workspace TEXT NOT NULL REFERENCES workspaces ON DELETE CASCADE,
    member TEXT NOT NULL, issuer TEXT NOT NULL, request TEXT NOT NULL,
    action TEXT NOT NULL CHECK(action IN ('create','reply')), digest TEXT NOT NULL, payload TEXT,
    position INTEGER NOT NULL UNIQUE, created INTEGER NOT NULL, deadline INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','claimed','succeeded','failed','expired')),
    attempts INTEGER NOT NULL DEFAULT 0, lease TEXT, "leaseUntil" INTEGER,
    status INTEGER, task TEXT, finished INTEGER, UNIQUE(workspace,member,request)
  );
  CREATE INDEX IF NOT EXISTS dispatch_pending ON dispatch_jobs(state,position) WHERE finished IS NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS dispatch_active ON dispatch_jobs(workspace) WHERE state='claimed';
  CREATE TABLE IF NOT EXISTS dispatch_audit(
    job TEXT NOT NULL REFERENCES dispatch_jobs ON DELETE CASCADE, attempt INTEGER NOT NULL,
    state TEXT NOT NULL, at INTEGER NOT NULL, worker TEXT, status INTEGER, PRIMARY KEY(job,attempt,state)
  );`;

const waitLimit = 15 * 60, leaseSeconds = 45, attempts = 3;

function receipt({ id, action, state, task, status, request }) {
  return { id, action, state, taskId: task, status, requestId: request };
}

function encode({ workspace, member, keyId, requestId, action, machine, prompt, delivery, expires, desktop, workflow, ...extra }) {
  for (const value of [workspace, member, keyId, requestId]) field(value, "dispatch identity");
  if (["workflow","automation","review","delivery"].includes(action)) {
    requireThat(workflow && typeof workflow === "object" && !Array.isArray(workflow) && !Object.keys(extra).length &&
      [prompt, machine, delivery, desktop].every(v => v === undefined) && Number.isSafeInteger(expires),
    "Invalid workflow request.");
    return { workspace, member, keyId, requestId, action, workflow, expires };
  }
  requireThat(workflow === undefined, "Invalid dispatch request.");
  field(prompt, "prompt", 16000);
  requireThat(!Object.keys(extra).length && Number.isSafeInteger(expires) &&
    (action === "create" ? machine === null && delivery === undefined :
      action === "reply" && field(machine, "task") && (delivery === undefined || ["queue","steer"].includes(delivery))),
    "Invalid dispatch request.");
  return { workspace, member, keyId, requestId, action, machine, prompt, delivery, expires, desktop };
}

export function dispatchQueue(store, dispatchSecret, clock = now, accepted, admissionOnly = false) {
  const { one, all, run, atomic, lock } = store;
  requireThat(dispatchSecret, "Dispatch is not configured.", 503);
  const key = hkdfSync("sha256", dispatchSecret, "", "carbon/dispatch/v1", 32);
  const identity = hkdfSync("sha256", dispatchSecret, "", "carbon/dispatch-identity/v1", 32);
  const digest = text => createHmac("sha256", identity).update(text).digest("hex");
  const aad = row => Buffer.from(JSON.stringify([row.id, row.workspace, row.member, row.issuer, row.request,
    row.action, row.digest, row.position, row.created, row.deadline]));

  function seal(row, text) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(row));
    const bytes = Buffer.concat([cipher.update(text), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), bytes]).toString("base64");
  }

  async function open(row, at) {
    try {
      const bytes = Buffer.from(row.payload, "base64");
      if (bytes.toString("base64") !== row.payload) throw new Error();
      const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12), { authTagLength: 16 });
      cipher.setAAD(aad(row));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
    } catch {
      requireThat(!admissionOnly, "Invalid dispatch record.", 503);
      await settle(row, at, "failed", 500);
      return null;
    }
  }

  const audit = (row, at, worker = null) => run(`INSERT INTO dispatch_audit(job,attempt,state,at,worker,status)
    VALUES(?,?,?,?,?,?)`, row.id, row.attempts, row.state, at, worker, row.status);

  async function settle(row, at, state, status, task = null) {
    await run(`UPDATE dispatch_jobs SET state=?,status=?,task=?,finished=?,lease=NULL,"leaseUntil"=NULL,payload=NULL
      WHERE id=?`, state, status, task, at, row.id);
    Object.assign(row, { state, status, task });
    await audit(row, at);
    return receipt(row);
  }

  function transaction(action) {
    return atomic(async () => {
      const gate = await one("SELECT position FROM dispatch_lock WHERE id=1" + lock);
      requireThat(gate, "Dispatch is unavailable.", 503);
      const at = clock();
      if (admissionOnly) return action(at, gate.position);
      const stale = await all(`SELECT * FROM dispatch_jobs WHERE finished IS NULL
        AND (deadline<=? OR "leaseUntil"<=?)` + lock, at, at);
      for (const row of stale) {
        const task = row.attempts && await accepted?.(row);
        if (task) {
          if (await open(row, at)) await settle(row, at, "succeeded", 200, task);
        } else if (row.deadline <= at) await settle(row, at, "expired", 410);
        else if (row.attempts >= attempts) await settle(row, at, "failed", 503);
        else {
          await run(`UPDATE dispatch_jobs SET state='queued',lease=NULL,"leaseUntil"=NULL WHERE id=?`, row.id);
          await audit({ ...row, state: "queued", status: null }, at);
        }
      }
      return action(at, gate.position);
    });
  }

  async function existing(row, at) {
    if (row.finished === null) await open(row, at);
    return receipt(row);
  }

  async function pendingControls(workspace, machine, at, before) {
    const rows = await all(`SELECT * FROM dispatch_jobs WHERE workspace=? AND action='workflow'
      AND finished IS NULL AND position<?`, workspace, before);
    const controls = [];
    for (const row of rows) {
      const job = await open(row, at);
      if (job?.workflow?.data?.id === machine) controls.push({ row, action: job.workflow.action });
    }
    return controls;
  }

  async function reserveStop(job, at, position) {
    if (job.action !== "workflow" || job.workflow.action !== "taskStop") return false;
    const machine = job.workflow.data.id;
    const controls = await pendingControls(job.workspace, machine, at, position + 1);
    if (controls.some(c => c.action === "taskStop")) return false;
    return controls.some(c => c.action === "taskResume") || await one(`SELECT 1 FROM machines
      WHERE workspace=? AND id=? AND state IN ('running','starting')`, job.workspace, machine);
  }

  async function enqueue(job, reserveHold) {
    const { expires, ...request } = encode(job);
    const text = JSON.stringify({ ...request, expires });
    const { workspace, member, keyId, requestId, action } = request;
    const fingerprint = digest(JSON.stringify(request));
    return transaction(async (at, position) => {
      const prior = await one("SELECT * FROM dispatch_jobs WHERE workspace=? AND member=? AND request=?",
        workspace, member, requestId);
      if (prior) {
        requireThat(prior.issuer === keyId && prior.digest === fingerprint, "This requestId was used for different work.", 409);
        return existing(prior, at);
      }
      requireThat(expires > at, "Dispatch request expired.", 410);
      const { total, local } = await one(`SELECT COUNT(*) total,COUNT(CASE WHEN workspace=? THEN 1 END) local
        FROM dispatch_jobs WHERE finished IS NULL`, workspace);
      requireThat((Number(total) < 256 && Number(local) < 32) || await reserveHold?.() ||
        await reserveStop(job, at, position), "Dispatch queue full.", 429);
      const row = { id: randomUUID(), workspace, member, issuer: keyId, request: requestId, action, digest: fingerprint,
        position: position + 1, created: at, deadline: Math.min(at + waitLimit, expires) };
      await run("UPDATE dispatch_lock SET position=? WHERE id=1", row.position);
      const saved = await one(`INSERT INTO dispatch_jobs(id,workspace,member,issuer,request,action,digest,
        position,created,deadline,payload) VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING *`,
        row.id, workspace, member, keyId, requestId, action, row.digest, row.position, at, row.deadline, seal(row, text));
      await audit(saved, at);
      return receipt(saved);
    });
  }

  function lookup({ workspace, member, keyId, requestId }) {
    return transaction(async at => {
      requireThat([workspace, member, keyId, requestId].every(v => typeof v === "string"), "Dispatch request not found.", 404);
      const row = await one("SELECT * FROM dispatch_jobs WHERE workspace=? AND member=? AND issuer=? AND request=?",
        workspace, member, keyId, requestId);
      requireThat(row, "Dispatch request not found.", 404);
      return existing(row, at);
    });
  }

  const leaseDigest = (row, lease) => digest(JSON.stringify([row.id, row.attempts, row.leaseUntil, lease]));

  async function renew(row, at, lease) {
    row.leaseUntil = Math.min(row.deadline, at + leaseSeconds);
    await run(`UPDATE dispatch_jobs SET state='claimed',attempts=?,lease=?,"leaseUntil"=? WHERE id=?`,
      row.attempts, leaseDigest(row, lease), row.leaseUntil, row.id);
    return true;
  }

  function claim(worker, ready) {
    return transaction(async at => {
      field(worker, "worker", 256);
      const { count } = await one("SELECT COUNT(*) count FROM dispatch_jobs WHERE state='claimed'");
      if (Number(count) >= 4) return null;
      let position = 0;
      for (;;) {
        const row = await one(`SELECT * FROM dispatch_jobs j WHERE j.position>? AND j.finished IS NULL AND j.state='queued' AND NOT EXISTS
          (SELECT 1 FROM dispatch_jobs active WHERE active.workspace=j.workspace AND active.state='claimed')
          ORDER BY position LIMIT 1` + lock, position);
        if (!row) return null;
        position = row.position;
        const job = await open(row, at);
        if (!job || (ready && !await ready(job))) continue;
        const lease = randomBytes(32).toString("base64url");
        row.attempts++;
        row.state = "claimed";
        await renew(row, at, lease);
        await audit(row, at, worker);
        return { id: row.id, job, lease };
      }
    });
  }

  async function held({ id, lease, job }, action) {
    const result = await transaction(async () => {
      if (typeof id !== "string" || typeof lease !== "string") return;
      const row = await one("SELECT * FROM dispatch_jobs WHERE id=? AND state='claimed'" + lock, id);
      const at = clock();
      if (!row || !(row.leaseUntil > at) || row.deadline <= at || row.lease !== leaseDigest(row, lease)) return;
      const original = await open(row, at);
      if (original && isDeepStrictEqual(original, job)) return action(row, at, lease);
    });
    requireThat(result, "Dispatch lease lost.", 409);
    return result;
  }

  const validate = claim => held(claim, renew);

  function finish(claim, { status, taskId }) {
    return held(claim, async (row, at) => {
      requireThat(Number.isInteger(status) && status >= 100 && status <= 599, "Invalid dispatch status.");
      const ok = status >= 200 && status < 300;
      if (ok && claim.job.action === "workflow" && claim.job.workflow.action === "taskStop") {
        const controls = await pendingControls(row.workspace, claim.job.workflow.data.id, at, row.position);
        for (const control of controls) {
          if (control.action === "taskResume") await settle(control.row, at, "failed", 409);
        }
      }
      return settle(row, at, ok ? "succeeded" : "failed", status, ok && taskId != null ? field(taskId, "task") : null);
    });
  }

  function stats() {
    return transaction(async () => {
      const counts = { queued: 0, claimed: 0, succeeded: 0, failed: 0, expired: 0 };
      for (const { state, n } of await all("SELECT state,COUNT(*) n FROM dispatch_jobs GROUP BY state")) counts[state] = Number(n);
      return counts;
    });
  }
  return admissionOnly ? { enqueue, lookup, stats } : { enqueue, claim, validate, finish, lookup, stats };
}
