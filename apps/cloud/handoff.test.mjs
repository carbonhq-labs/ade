import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { chat, initialize, rpc } from "./carbon.mjs";

async function serve(t, home) {
  const state = join(home, ".carbon");
  const binary = fileURLToPath(new URL("../desktop/src-tauri/target/debug/carbon-serve", import.meta.url));
  await copyFile(new URL("fixture-agent.mjs", import.meta.url), join(home, "claude"));
  await chmod(join(home, "claude"), 0o700);
  await symlink(process.execPath, join(home, "node"));
  const proc = spawn(binary, ["--port", "0"], { cwd: home, stdio: "ignore", env: {
    HOME: home, CARBON_HOME: state, CARBON_NO_ANALYTICS: "1", PATH: `${home}:/usr/bin:/bin`,
  } });
  await once(proc, "spawn");
  t.after(async () => {
    if (proc.exitCode === null && !proc.signalCode && proc.kill()) await once(proc, "exit");
  });
  for (let i = 0; i < 150; i++) {
    const marker = await readFile(join(state, "serve-port"), "utf8").catch(() => "");
    if (marker) return { home, port: Number(marker.split("\n")[0]), token: (await readFile(join(state, "serve-token"), "utf8")).trim() };
    await wait(50);
  }
  assert.fail("carbon-serve did not start");
}

test("two real Carbon servers continue a task both ways without changing a dirty local checkout", async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "handoff-"));
  const local = join(root, "local");
  const vm = join(root, "machine");
  const source = join(local, "project");
  const target = join(vm, "project");
  await mkdir(source, { recursive: true });
  await mkdir(vm);
  const git = (...args) => execFileSync("git", args, { cwd: source, stdio: "pipe" });
  git("init", "-q");
  await writeFile(join(source, "code.txt"), "initial\n");
  await writeFile(join(source, ".gitignore"), "ignored.txt\n.claude/\n");
  git("add", ".");
  git("commit", "-qm", "Initial fixture");
  git("clone", "-q", source, target);
  const laptop = await serve(t, local);
  const cloud = await serve(t, vm);
  t.after(() => rm(root, { recursive: true, force: true }));
  const m = { kind: "task", name: "Continue this task", harness: "claude_code", permissionMode: "manual" };
  m.session = await initialize(laptop, m, source);
  for (let i = 0; i < 100; i++) {
    const result = await chat(laptop, m);
    if (result.lastTurn === "success" && !result.working) break;
    await wait(80);
  }
  await writeFile(join(source, "code.txt"), "modified\n");
  await writeFile(join(source, "added.txt"), "untracked\n");
  await writeFile(join(source, "ignored.txt"), "must stay here");
  const checkpoint = await rpc(laptop, "managed_capture", { sessionId: m.session });
  assert.deepEqual(checkpoint.changes.map(f => f.path).sort(), ["added.txt", "code.txt"]);
  assert.deepEqual(checkpoint.history.map(e => e.payload.type), ["user_message", "assistant_text"]);
  await rpc(cloud, "add_project", { path: target });
  const restore = () => rpc(cloud, "managed_restore", { cwd: target, checkpoint, inPlace: true });
  await writeFile(join(target, "added.txt"), "in the way");
  await assert.rejects(restore(), { status: 409 });
  assert.equal(await readFile(join(target, "added.txt"), "utf8"), "in the way");
  await rm(join(target, "added.txt"));
  const snapshot = await restore();
  assert.equal(snapshot.cwd, target);
  assert.equal(snapshot.permissionMode, "manual");
  assert.equal(await readFile(join(target, "code.txt"), "utf8"), "modified\n");
  assert.equal(await readFile(join(target, "added.txt"), "utf8"), "untracked\n");
  await assert.rejects(readFile(join(target, "ignored.txt")), { code: "ENOENT" });
  await writeFile(join(target, "code.txt"), "cloud edit\n");
  const back = await rpc(cloud, "managed_capture", { sessionId: snapshot.sessionId });
  const result = await rpc(laptop, "managed_restore", { cwd: source, checkpoint: back, inPlace: false });
  assert.notEqual(result.cwd, source);
  assert.equal(await readFile(join(result.cwd, "code.txt"), "utf8"), "cloud edit\n");
  assert.equal(await readFile(join(source, "code.txt"), "utf8"), "modified\n");
  assert.equal(result.events[0].payload.text, m.name);
  assert.equal(result.events.length, 2);
});

test("a managed install can be confirmed after losing its reply without replaying worktree setup", async t => {
  const home = await mkdtemp(join(await realpath(tmpdir()), "cloud-install-"));
  const cwd = join(home, "project");
  await mkdir(cwd);
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
  git("init", "-q");
  await writeFile(join(cwd, "carbon.json"), JSON.stringify({ worktree: { setup: "touch unexpected" } }));
  git("add", ".");
  git("commit", "-qm", "Initial fixture");
  const conn = await serve(t, home);
  t.after(() => rm(home, { recursive: true, force: true }));
  await rpc(conn, "add_project", { path: cwd });
  const checkpoint = {
    head: git("rev-parse", "HEAD"), changes: [{ path: "new.txt", original: null, content: "b2s=" }],
    title: "Test", harness: "claude_code", model: "opus", effort: null, fast: false,
    history: [{ id: randomUUID(), sessionId: randomUUID(), harness: "claude_code", seq: 1, ts: new Date().toISOString(),
      payload: { type: "user_message", text: "previous" } }],
  };
  const check = operation => rpc(conn, "managed_outcome", { operation });
  const install = operation => rpc(conn, "managed_install", { operation, cwd, checkpoint });
  const late = randomUUID();
  assert.equal(await check(late), false);
  await assert.rejects(install(late), { status: 409 });
  const operation = randomUUID();
  assert.equal(await install(operation), operation);
  assert.equal(await check(operation), true);
  await assert.rejects(install(operation), { status: 409 });
  const machine = { session: operation, kind: "task", harness: "claude_code" };
  let log = await chat(conn, machine, "next");
  for (let i = 0; i < 100 && (log.working || !log.lastTurn); i++) {
    await wait(80);
    log = await chat(conn, machine);
  }
  assert.equal(log.lastTurn, "success");
  assert.deepEqual(log.messages.filter(m => m.role === "user").map(m => m.text), ["previous", "next"]);
  assert.equal(await readFile(join(cwd, "new.txt"), "utf8"), "ok");
  await assert.rejects(readFile(join(cwd, "unexpected")), { code: "ENOENT" });
});
