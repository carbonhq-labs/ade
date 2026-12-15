import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { boatDriver } from "./boat.mjs";
import { database } from "./database.mjs";
import { jobs, jobSchema } from "./jobs.mjs";

async function fixture(t) {
  const store = database(":memory:");
  t.after(() => store.close());
  await store.exec("CREATE TABLE machines(id TEXT PRIMARY KEY); INSERT INTO machines VALUES('vm');" + jobSchema);
  const secret = randomUUID();
  const m = { id: "vm", provider: "bx_vm", state: "running", deadline: 999 };
  const f = { boot: randomUUID(), launches: 0, running: true, kills: [] };
  const driver = boatDriver(null, async (op, vm, ...args) => {
    assert.equal(op, "exec");
    assert.equal(vm, m.provider);
    if (args.includes("/proc/sys/kernel/random/boot_id")) return JSON.stringify({ stdout: f.boot + "\n" });
    if (args.includes("--detach")) {
      f.launches++;
      if (f.lost) throw new Error("lost launch response");
      return '{"processId":42}';
    }
    if (args.includes("--kill")) {
      f.kills.push(args[1]);
      if (f.offline) throw new Error("offline");
      if (!f.delayed) f.running = false;
      return "{}";
    }
    assert.deepEqual(args, ["--status", "42", "--json"]);
    return JSON.stringify({ running: f.running });
  });
  f.restart = () => { f.api = jobs(store, driver, secret, () => 100); };
  f.restart();
  f.start = () => f.api.act(m, "jobStart", { requestId: randomUUID(), command: "test", timeout: 60 });
  f.resume = () => f.api.reconcile(m);
  f.stop = () => f.api.interrupt(m);
  return f;
}

test("a warm resume must retire the interrupted process before another launch", async t => {
  const f = await fixture(t);
  await f.start();
  f.offline = true;
  await f.stop();
  f.restart();
  assert.equal(await f.api.active("vm"), false);
  await assert.rejects(f.start(), { status: 409 });
  await assert.rejects(f.resume(), { stopMachine: true });
  f.offline = false;
  f.delayed = true;
  await assert.rejects(f.resume(), { stopMachine: true });
  await assert.rejects(f.start(), { status: 409 });
  assert.equal(f.launches, 1);
  f.delayed = false;
  await f.resume();
  await f.resume();
  assert.deepEqual(f.kills, ["42", "42", "42", "42"]);
  const { jobs } = await f.start();
  assert.deepEqual(jobs.map(j => j.state), ["running", "interrupted"]);
  assert.equal(f.launches, 2);
});

test("an ambiguous launch remains blocked until a changed kernel boot proves it is gone", async t => {
  const f = await fixture(t);
  f.lost = true;
  await assert.rejects(f.start(), { stopMachine: true });
  await f.stop();
  f.restart();
  await assert.rejects(f.resume(), { stopMachine: true });
  f.boot = "";
  await assert.rejects(f.resume(), { stopMachine: true });
  f.boot = randomUUID();
  await f.resume();
  f.lost = false;
  await f.start();
  assert.deepEqual(f.kills, []);
  assert.equal(f.launches, 2);
});

test("a stopped process and a reused PID after a reboot are not killed on resume", async t => {
  for (const reboot of [false, true]) {
    const f = await fixture(t);
    await f.start();
    f.offline = true;
    await f.stop();
    if (reboot) f.boot = randomUUID();
    else f.running = false;
    await f.resume();
    await f.start();
    assert.deepEqual(f.kills, ["42"]);
  }
});
