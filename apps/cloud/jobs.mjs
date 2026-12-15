import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { field, now, Refusal, requireThat } from "./plans.mjs";

export const jobSchema = `
  CREATE TABLE IF NOT EXISTS machine_jobs(
    machine TEXT NOT NULL REFERENCES machines ON DELETE CASCADE, id TEXT NOT NULL, position INTEGER NOT NULL,
    command TEXT NOT NULL, state TEXT NOT NULL, started INTEGER NOT NULL, deadline INTEGER NOT NULL,
    pid TEXT, requested TEXT, finished INTEGER, "exitCode" INTEGER, output TEXT,
    PRIMARY KEY(machine,id), UNIQUE(machine,position)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS supervised_job ON machine_jobs(machine) WHERE finished IS NULL OR requested='interrupted';
  CREATE TABLE IF NOT EXISTS machine_job_boots(
    machine TEXT NOT NULL, id TEXT NOT NULL, boot TEXT NOT NULL,
    PRIMARY KEY(machine,id), FOREIGN KEY(machine,id) REFERENCES machine_jobs(machine,id) ON DELETE CASCADE
  );`;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const credential = /-----(?:BEGIN|END) [A-Z0-9 ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-|AKIA|xox[baprs]-)[\w-]{16,}|\bbearer\s+\S+|(?:password|token|secret|api[_-]?key|authorization)["']?\s*[:=]\s*\S+|:\/\/[^\s/:]+:[^\s/]+@/i;

function tail(text) {
  if (credential.test(text)) return "[Output hidden: possible credentials]";
  return Buffer.from(text.slice(-16384)).subarray(-16384).toString().replace(/^\ufffd|[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

function uncertain() {
  const error = new Refusal(502, "Couldn’t confirm the job’s state. The machine must stop.");
  error.stopMachine = true;
  throw error;
}

export function jobs(store, driver, authSecret, clock = now, activity) {
  const { one, all, run } = store;
  const key = hkdfSync("sha256", authSecret, "", "carbon/jobs/v1", 32);
  const aad = (job, column) => Buffer.from(JSON.stringify([job.machine, job.id, column]));
  function encode(job, column, text) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(job, column));
    const body = Buffer.concat([cipher.update(text), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64");
  }
  function decode(job, column) {
    const bytes = Buffer.from(job[column], "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(aad(job, column));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
  }
  const current = id => one("SELECT machine,id,pid,requested,deadline FROM machine_jobs WHERE machine=? AND finished IS NULL", id);
  const find = (m, id) => one("SELECT * FROM machine_jobs WHERE machine=? AND id=?", m.id, id);

  async function start(m, { requestId, command, timeout }, execute) {
    requireThat(typeof requestId === "string" && uuid.test(requestId), "Check the job request ID.");
    field(command, "command", 4096);
    requireThat(!credential.test(command), "Remove credentials from the command.");
    requireThat(Number.isInteger(timeout) && timeout >= 60 && timeout <= 21600, "Choose a timeout between one minute and six hours.");
    const id = requestId.toLowerCase();
    const previous = await find(m, id);
    if (previous) {
      if (previous.state === "starting") uncertain();
      requireThat(previous.deadline - previous.started === timeout && decode(previous, "command") === command,
        "This request ID belongs to a different job.", 409);
      return;
    }
    requireThat(m.state === "running" && m.deadline > clock(), "Resume this machine first.", 409);
    requireThat(driver.startJob && driver.jobStatus && driver.cancelJob, "Jobs are unavailable on this machine.", 503);
    const boot = await driver.jobBootId?.(m);
    const started = clock();
    requireThat(m.deadline > started, "Resume this machine first.", 409);
    const encrypted = encode({ machine: m.id, id }, "command", command);
    await store.atomic(async () => {
      const result = await run(`INSERT INTO machine_jobs(machine,id,position,command,state,started,deadline)
        SELECT ?,?,COALESCE(MAX(position),0)+1,?,'starting',?,? FROM machine_jobs WHERE machine=?
        ON CONFLICT DO NOTHING`, m.id, id, encrypted, started, started + timeout, m.id);
      requireThat(result.changes, "A job is already running on this machine.", 409);
      if (boot) await run("INSERT INTO machine_job_boots(machine,id,boot) VALUES(?,?,?)", m.id, id, boot);
    });
    try {
      const pid = field(await driver.startJob(m, execute ?? command, timeout), "job process", 512);
      await store.atomic(async () => {
        const saved = await run("UPDATE machine_jobs SET pid=?,state='running' WHERE machine=? AND id=? AND state='starting'", pid, m.id, id);
        if (!saved.changes) uncertain();
        await activity?.record(m.id, "job_running", { source: `job:${id}:start` });
      });
    } catch { uncertain(); }
    if (clock() >= started + timeout) await tick(m);
  }
  async function finish(row, state, exitCode = null, output = null) {
    await store.atomic(async () => {
      const saved = await run(`UPDATE machine_jobs SET state=?,finished=?,"exitCode"=?,output=COALESCE(?,output),pid=NULL,requested=NULL
        WHERE machine=? AND id=? AND finished IS NULL`, state, clock(), exitCode, output, row.machine, row.id);
      if (saved.changes) await activity?.record(row.machine, "job_" + state, { source: `job:${row.id}:end` });
    });
  }
  async function markInterrupted(id) {
    return store.atomic(async () => {
      const row = await one(`UPDATE machine_jobs SET state='interrupted',finished=?,requested='interrupted'
        WHERE machine=? AND finished IS NULL RETURNING machine,id,pid`, clock(), id);
      if (row) await activity?.record(id, "job_interrupted", { source: `job:${row.id}:end` });
      return row;
    });
  }
  async function interrupt(m) {
    const row = await markInterrupted(m.id);
    if (row?.pid && m.state !== "stopped") {
      try { await driver.cancelJob(m, row.pid); } catch { return; }
      await clearInterruption(row);
    }
  }
  async function clearInterruption(row) {
    await run(`UPDATE machine_jobs SET pid=NULL,requested=NULL
      WHERE machine=? AND id=? AND requested='interrupted'`, row.machine, row.id);
  }
  async function reconcile(m) {
    await markInterrupted(m.id);
    const row = await one(`SELECT machine,id,pid,boot FROM machine_jobs LEFT JOIN machine_job_boots USING(machine,id)
      WHERE machine=? AND requested='interrupted'`, m.id);
    if (!row) return;
    try {
      const boot = row.boot && await driver.jobBootId(m);
      if (!boot || boot === row.boot) {
        if (!row.pid) uncertain();
        const status = await driver.jobStatus(m, row.pid);
        if (status?.running === true) await driver.cancelJob(m, row.pid);
        else if (status?.running !== false) uncertain();
      }
    } catch { uncertain(); }
    await clearInterruption(row);
  }
  async function cancel(m, row, state) {
    if (!row.pid) uncertain();
    if (!row.requested) await run("UPDATE machine_jobs SET requested=? WHERE machine=? AND id=?", state, m.id, row.id);
    try { await driver.cancelJob(m, row.pid); } catch { uncertain(); }
    await finish(row, row.requested ?? state);
  }
  async function tick(m) {
    const row = await current(m.id);
    if (!row) return;
    if (m.state === "stopped") return interrupt(m);
    if (!row.pid) uncertain();
    if (row.requested) return cancel(m, row, row.requested);
    let status;
    try { status = await driver.jobStatus(m, row.pid); } catch { uncertain(); }
    if (typeof status?.running !== "boolean") uncertain();
    const output = typeof status.output === "string" ? encode(row, "output", tail(status.output)) : null;
    if (!status.running) {
      const code = Number.isInteger(status.exitCode) && Math.abs(status.exitCode) <= 2147483647 ? status.exitCode : null;
      const timedOut = clock() >= row.deadline && [124, 137, null].includes(code);
      return finish(row, timedOut ? "timed_out" : code === 0 ? "succeeded" : "failed", code, output);
    }
    if (clock() >= row.deadline) return cancel(m, row, "timed_out");
    if (output) await run("UPDATE machine_jobs SET output=? WHERE machine=? AND id=?", output, m.id, row.id);
  }
  async function act(m, action, data, execute) {
    requireThat(!driver.disabled && !driver.simulated, "Jobs require a managed machine.", 503);
    if (action === "jobStart") await start(m, data, execute);
    else if (action === "jobCancel") {
      const row = await find(m, field(data.job, "job"));
      requireThat(row, "Job not found.", 404);
      if (row.finished === null) {
        if (m.state === "stopped") await interrupt(m);
        else await cancel(m, row, clock() >= row.deadline ? "timed_out" : "cancelled");
      }
    } else requireThat(action === "jobList", "Unknown operation.");
    const rows = await all("SELECT * FROM machine_jobs WHERE machine=? ORDER BY position DESC LIMIT 20", m.id);
    return { jobs: rows.map(row => ({
      id: row.id, command: decode(row, "command"), state: row.state, started: row.started, deadline: row.deadline,
      finished: row.finished, exitCode: row.exitCode, output: row.output ? decode(row, "output") : undefined,
    })) };
  }
  return {
    act, tick, interrupt, reconcile,
    active: async id => !!await current(id),
    remove: id => run("DELETE FROM machine_jobs WHERE machine=?", id),
  };
}
