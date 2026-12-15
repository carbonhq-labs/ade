import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { database } from "./database.mjs";
import { jobs, jobSchema } from "./jobs.mjs";
import { Refusal } from "./plans.mjs";

const request = () => ({ command: "pnpm test", requestId: randomUUID(), timeout: 5400 });
const mustStop = error => error instanceof Refusal && error.status === 502 && error.stopMachine && !error.message.includes("private");

async function fixture(t) {
  const dir = await mkdtemp(tmpdir() + "/carbon-jobs-");
  const secret = randomUUID();
  const clock = () => f.time;
  const m = { id: "vm", state: "running", deadline: 1800 };
  const f = {
    m, time: 100, launches: [], cancellations: [], status: { running: true },
    driver: {
      async startJob(machine, command, timeout) {
        f.launches.push({ machine: machine.id, command, timeout });
        return "process-1";
      },
      async jobStatus(machine, pid) {
        assert.equal(pid, "process-1");
        return f.status;
      },
      async cancelJob(machine, pid) { f.cancellations.push([machine.id, pid]); },
    },
    async reopen() {
      await f.store?.close();
      f.store = database(dir + "/jobs.sqlite");
      await f.store.exec("CREATE TABLE IF NOT EXISTS machines(id TEXT PRIMARY KEY);" + jobSchema);
      f.api = jobs(f.store, f.driver, secret, clock);
    },
    start: (data = request()) => f.api.act(m, "jobStart", data),
    cancel: job => f.api.act(m, "jobCancel", { job }),
    list: async () => (await f.api.act(m, "jobList", {})).jobs,
  };
  t.after(async () => {
    await f.store.close();
    await rm(dir, { recursive: true, force: true });
  });
  await f.reopen();
  await f.store.run("INSERT INTO machines VALUES('vm'),('other')");
  return f;
}

test("a 75-minute job survives lease renewals and a service restart without launching twice", async t => {
  const f = await fixture(t);
  const data = request();
  const { jobs: [job] } = await f.start(data);
  assert.equal(job.state, "running");
  assert.equal(job.deadline, 5500);
  assert.equal(await f.api.active(f.m.id), true);
  await assert.rejects(f.start(), { status: 409 });
  await assert.rejects(f.start({ ...data, command: "other" }), { status: 409 });
  f.time += 1500;
  f.m.deadline += 1800;
  f.status.output = "working on private tests";
  await f.api.tick(f.m);
  await f.reopen();
  const retry = await f.start(data);
  assert.equal(retry.jobs[0].output, f.status.output);
  const stored = JSON.stringify(await f.store.one("SELECT * FROM machine_jobs"));
  assert(!stored.includes(data.command) && !stored.includes(f.status.output));
  f.time += 1500;
  f.m.deadline += 1800;
  await f.api.tick(f.m);
  f.time += 1500;
  f.status = { running: false, exitCode: 0, output: "x".repeat(100000) + "complete" };
  await f.api.tick(f.m);
  const { jobs: [done] } = await f.start(data);
  assert.equal(done.state, "succeeded");
  assert.equal(done.finished - done.started, 75 * 60);
  assert.equal(done.exitCode, 0);
  assert(done.output.endsWith("complete") && done.output.length <= 16384);
  assert.deepEqual(f.launches, [{ machine: "vm", command: data.command, timeout: 5400 }]);
  assert.equal(await f.api.active(f.m.id), false);
});

test("cancel is scoped to the machine and the exact job; stale retries never stop a newer job", async t => {
  const f = await fixture(t);
  const { jobs: [job] } = await f.start();
  await assert.rejects(f.api.act({ ...f.m, id: "other" }, "jobCancel", { job: job.id }), { status: 404 });
  assert.equal((await f.cancel(job.id)).jobs[0].state, "cancelled");
  await f.start();
  await f.cancel(job.id);
  assert.deepEqual(f.cancellations, [["vm", "process-1"]]);
  f.status = { running: false, exitCode: 1, output: "Authorization: Bearer private" };
  await f.api.tick(f.m);
  const history = await f.list();
  assert.deepEqual(history.map(j => j.state), ["failed", "cancelled"]);
  assert.equal(history[0].exitCode, 1);
  assert(!history[0].output.includes("private"));
  await f.api.remove("vm");
  assert.deepEqual(await f.list(), []);
});

test("the deadline cancels an active job even when nobody polls the list", async t => {
  const f = await fixture(t);
  await f.start({ ...request(), timeout: 60 });
  f.time += 59;
  await f.api.tick(f.m);
  assert.equal(f.cancellations.length, 0);
  f.time++;
  await f.api.tick(f.m);
  await f.api.tick(f.m);
  assert.deepEqual(f.cancellations, [["vm", "process-1"]]);
  assert.equal((await f.list())[0].state, "timed_out");
});

test("a completed build reported at its deadline is not killed or recorded as a timeout", async t => {
  const f = await fixture(t);
  await f.start({ ...request(), timeout: 60 });
  f.time += 60;
  f.status = { running: false, exitCode: 0, output: "Done" };
  await f.api.tick(f.m);
  assert.equal(f.cancellations.length, 0);
  assert.equal((await f.list())[0].state, "succeeded");
});

test("missing exit codes never count as success, and a machine stop cancels its active job", async t => {
  const f = await fixture(t);
  await f.start();
  f.status = { running: false, exitCode: null };
  await f.api.tick(f.m);
  const { jobs: [job] } = await f.start({ ...request(), timeout: 21600 });
  assert.equal(job.deadline - job.started, 21600);
  await f.api.interrupt(f.m, "stop");
  await f.api.interrupt(f.m, "stop");
  assert.deepEqual(f.cancellations, [["vm", "process-1"]]);
  assert.deepEqual((await f.list()).map(j => j.state), ["interrupted", "failed"]);
});

test("an ambiguous launch survives restart as a stop obligation, never a second launch", async t => {
  const f = await fixture(t);
  const data = request();
  let attempts = 0;
  f.driver.startJob = async () => {
    attempts++;
    throw new Error("private provider details");
  };
  await assert.rejects(f.start(data), mustStop);
  await f.reopen();
  assert.equal(await f.api.active("vm"), true);
  await assert.rejects(f.api.tick(f.m), mustStop);
  await assert.rejects(f.start(data), mustStop);
  await f.api.interrupt(f.m, "sleep");
  f.m.state = "stopped";
  assert.equal((await f.start(data)).jobs[0].state, "interrupted");
  assert.equal(attempts, 1);
});

test("unconfirmed status or cancellation requires a stop; offline interruption still closes the row", async t => {
  const f = await fixture(t);
  const { jobs: [job] } = await f.start();
  f.status = {};
  await assert.rejects(f.api.tick(f.m), mustStop);
  f.driver.jobStatus = f.driver.cancelJob = async () => { throw new Error("private response"); };
  await assert.rejects(f.api.tick(f.m), mustStop);
  await assert.rejects(f.cancel(job.id), mustStop);
  await f.api.interrupt(f.m, "delete");
  assert.equal(await f.api.active("vm"), false);
  assert.equal((await f.list())[0].state, "interrupted");
});

test("restart resumes a pending cancellation instead of polling a running process", async t => {
  const f = await fixture(t);
  const { jobs: [job] } = await f.start();
  const cancel = f.driver.cancelJob;
  f.driver.cancelJob = async () => { throw new Error("disconnected"); };
  await assert.rejects(f.cancel(job.id), mustStop);
  await f.reopen();
  f.driver.cancelJob = cancel;
  await f.api.tick(f.m);
  assert.equal((await f.list())[0].state, "cancelled");
  assert.deepEqual(f.cancellations, [["vm", "process-1"]]);
});

test("invalid requests, stopped machines, local demos and previews never start processes", async t => {
  const f = await fixture(t);
  for (const timeout of [59, 21601, 60.5, "60", undefined]) {
    await assert.rejects(f.start({ ...request(), timeout }), { status: 400 });
  }
  for (const command of ["", " ", "a\0b", "x".repeat(4097), "TOKEN=private make"]) {
    await assert.rejects(f.start({ ...request(), command }), { status: 400 });
  }
  await assert.rejects(f.start({ ...request(), requestId: "x" }), { status: 400 });
  await assert.rejects(f.api.act({ ...f.m, state: "stopped" }, "jobStart", request()), { status: 409 });
  f.driver.simulated = true;
  await assert.rejects(f.start(), { status: 503 });
  f.driver.simulated = false;
  f.driver.disabled = true;
  await assert.rejects(f.start(), { status: 503 });
  assert.deepEqual(f.launches, []);
});
