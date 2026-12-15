import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync,
  rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import { inspect } from "./inspection.mjs";

const vm = "bx_fixture";
const text = frame => Buffer.from(frame.output, "base64").toString();

function fixture(t, { clock = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), "carbon-inspect-"));
  const project = join(home, "project");
  mkdirSync(project);
  const env = { HOME: home, PATH: process.env.PATH, LANG: "C.UTF-8" };
  const calls = [], uploads = [], daemons = [];
  t.after(async () => {
    for (const child of daemons) {
      if (child.exitCode != null || child.signalCode) continue;
      child.kill();
      await once(child, "exit");
    }
    rmSync(home, { recursive: true, force: true });
  });
  async function boat(op, ...args) {
    calls.push([op, ...args]);
    if (op === "files") {
      const [put, machine, file, remote] = args;
      assert.equal(put, "put");
      assert.equal(machine, vm);
      assert.match(remote, /^\/home\/user\/\.carbon-input-[\da-f-]+$/);
      assert.equal(statSync(file).mode & 0o777, 0o600);
      uploads.push(file);
      copyFileSync(file, join(home, basename(remote)));
      return;
    }
    assert.equal(op, "exec");
    assert.equal(args[0], vm);
    const [bin, ...argv] = args.slice(args.indexOf("--") + 1);
    if (args.includes("--detach")) {
      if (clock) argv[2] = `import os, time
now = time.time
time.time = lambda: now() + (901 if os.path.exists(os.path.expanduser("~/advance")) else 0)
` + argv[2];
      daemons.push(spawn(bin, argv, { env, stdio: "ignore" }));
      return;
    }
    assert.equal(bin, "python3");
    assert(args.includes("--json"));
    const { stdout } = await promisify(execFile)(bin, argv, { env, timeout: 5000 });
    return JSON.stringify({ stdout });
  }
  const run = (op, data) => inspect(boat, vm, { op, ...data });
  const write = (path, value) => writeFileSync(join(project, path), value);
  return { run, home, project, write, calls, uploads, daemons };
}

test("inspection walks real directories without following links or returning secret paths", async t => {
  const { home, project, run, write } = fixture(t);
  mkdirSync(join(project, "src"));
  write("src/read me.md", "café\n");
  write("LICENSE", "MIT");
  write(".env", "hidden");
  write("credentials.json", "{}");
  write("secrets.txt", "hidden");
  write("public.pem", "hidden");
  write("outside", "private");
  linkSync(join(project, "outside"), join(home, "hardlink"));
  symlinkSync(home, join(project, "link"));
  symlinkSync("LICENSE", join(project, "filelink"));
  execFileSync("mkfifo", [join(project, "pipe")]);
  assert.deepEqual(await run("list"), { truncated: false, entries: [
    { name: "src", size: 0, directory: true },
    { name: "LICENSE", size: 3, directory: false },
  ] });
  assert.deepEqual(await run("list", { path: "src" }), { truncated: false, entries: [
    { name: "read me.md", size: 6, directory: false },
  ] });
  assert.deepEqual(await run("file", { path: "src/read me.md" }), { text: "café\n" });
  for (const path of ["", "..", "/root", "src//x", "src/../LICENSE", "src\\x", "src/.env", "src/\0", 1,
    ".git/config", "credentials.json", "secrets.txt", "public.pem", "pipe", "link/hardlink", "outside", "filelink", "src"]) {
    await assert.rejects(run("file", { path }), { status: 400 });
  }
  await assert.rejects(run("list", { path: "link" }), { status: 400 });
  renameSync(project, join(home, "elsewhere"));
  symlinkSync(join(home, "elsewhere"), project);
  await assert.rejects(run("list"), { status: 400 });
  await assert.rejects(run("file", { path: "LICENSE" }), { status: 400 });
  await assert.rejects(run("diff"), { status: 400 });
});

test("inspection bounds directory listings and only returns non-sensitive UTF-8 text", async t => {
  const { run, write } = fixture(t);
  for (let i = 0; i < 201; i++) write("file-" + i, "");
  const result = await run("list");
  assert.equal(result.entries.length, 200);
  assert(result.truncated);
  for (const value of ["-----BEGIN RSA PRIVATE KEY-----", "ghp_" + "A".repeat(20), "API_KEY=synthetic-example",
    Buffer.from([0xff]), "a\0b", "x".repeat(128 * 1024 + 1)]) {
    write("content", value);
    await assert.rejects(run("file", { path: "content" }), { status: 400 });
  }
});

test("the inspection diff includes untracked files and staged changes against HEAD", async t => {
  const { project, run, write } = fixture(t);
  const git = (...args) => execFileSync("git", args, { cwd: project, encoding: "utf8" });
  git("init", "-q");
  write("a.txt", "original\n");
  git("add", ".");
  git("commit", "-qm", "base");
  write("a.txt", "staged\n");
  git("add", ".");
  write("new.txt", "untracked\n");
  const { diff } = await run("diff");
  assert.match(diff, /-original\n\+staged\n/);
  assert.match(diff, /\+untracked\n/);
  assert.equal(git("show", ":a.txt"), "staged\n");
  write("new.txt", "password=synthetic-example");
  await assert.rejects(run("diff"), { status: 400 });
  write("new.txt", "safe");
  write("token.txt", "unsafe");
  await assert.rejects(run("diff"), { status: 400 });
});

async function until(run, terminal, offset, predicate) {
  for (let i = 0; i < 40; i++) {
    const frame = await run("read", { terminal, offset });
    if (predicate(frame)) return frame;
    await wait(25);
  }
  assert.fail("Expected terminal output did not arrive.");
}

test("a real PTY keeps its shell, supports resize and Ctrl-C and returns bounded byte-addressed output", async t => {
  const { run, project, home, calls, uploads } = fixture(t);
  const { id: terminal } = await run("open", { cols: 91, rows: 29 });
  const socket = statSync(join(home, ".carbon-pty.sock"));
  assert(socket.isSocket());
  assert.equal(socket.mode & 0o077, 0);
  const send = input => run("input", { terminal, input });
  await send("tag=interactive; test -t 0 && pwd && stty size; printf 'ready:%s\\n' \"$tag\"; sleep 30\r");
  const ready = await until(run, terminal, 0, frame => text(frame).includes("ready:interactive"));
  assert(text(ready).includes(project));
  assert.match(text(ready), /29 91/);
  assert.equal(ready.offset, Buffer.from(ready.output, "base64").length);
  assert.equal((await run("open")).id, terminal);
  await send("\x03");
  await run("resize", { terminal, cols: 110, rows: 37 });
  await send("stty size; printf 'résumé:%s\\n' \"$tag\"\r");
  const resumed = await until(run, terminal, ready.offset, frame => text(frame).includes("résumé:interactive"));
  assert.match(text(resumed), /37 110/);
  assert.equal(resumed.offset - ready.offset, Buffer.from(resumed.output, "base64").length);
  assert.equal(resumed.truncated, false);
  await send("printf '%080000d\\nend:%s\\n' 1 \"$tag\"\r");
  const full = await until(run, terminal, 0, frame => text(frame).includes("end:interactive"));
  assert(full.truncated);
  assert.equal(Buffer.from(full.output, "base64").length, 64 * 1024);
  assert(full.offset > 80000);
  await assert.rejects(run("read", { terminal, offset: 9999999 }), { status: 400 });
  await run("close", { terminal });
  await assert.rejects(run("input", { terminal, input: "never-run-this\r" }), { status: 409 });
  assert(!JSON.stringify(calls).includes("interactive"));
  assert(!JSON.stringify(calls).includes("never-run-this"));
  assert(uploads.every(file => !existsSync(file)));
  assert(!readdirSync(home).some(name => name.startsWith(".carbon-input-") || name === ".bash_history"));
  const reopened = await run("open");
  assert.notEqual(reopened.id, terminal);
  assert(!text(reopened).includes("interactive"));
  await run("input", { terminal: reopened.id, input: "exit\r" });
  const closed = await until(run, reopened.id, 0, frame => frame.closed);
  assert.match(text(closed), /exit/);
  await run("close", { terminal: reopened.id });
});

test("after a lost guest helper, input fails closed and open replaces the stale socket", async t => {
  const { run, daemons } = fixture(t);
  const { id: terminal } = await run("open");
  daemons[0].kill("SIGKILL");
  await once(daemons[0], "exit");
  await assert.rejects(run("read", { terminal }), { status: 409 });
  const fresh = await run("open");
  assert.notEqual(fresh.id, terminal);
  await assert.rejects(run("input", { terminal, input: "exit\r" }), { status: 409 });
  assert.equal((await run("read", { terminal: fresh.id })).closed, false);
  await run("close", { terminal: fresh.id });
});

test("an idle terminal expires with its shell after fifteen minutes", { timeout: 8000 }, async t => {
  const { run, home, project, daemons } = fixture(t, { clock: true });
  const { id: terminal } = await run("open");
  await run("input", { terminal, input: "echo $$ > pid; printf 'done:%s\\n' ready\r" });
  await until(run, terminal, 0, frame => text(frame).includes("done:ready"));
  const pid = Number(readFileSync(join(project, "pid"), "utf8"));
  assert(process.kill(pid, 0));
  const exited = once(daemons[0], "exit");
  writeFileSync(join(home, "advance"), "");
  assert.deepEqual(await exited, [0, null]);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  await assert.rejects(run("read", { terminal }), { status: 409 });
});

test("a failed delivery cleans up the private input file and never retries keystrokes", async () => {
  const calls = [];
  const input = "synthetic-terminal-input\r";
  const boat = async (...args) => {
    calls.push(args);
    if (args[0] === "files") assert.equal(readFileSync(args[3], "utf8"), input);
    if (args.includes("--json")) throw new Error("connection lost");
  };
  await assert.rejects(inspect(boat, vm, { op: "input", terminal: "b".repeat(32), input }), /connection lost/);
  assert.equal(calls.length, 3);
  assert(!existsSync(calls[0][3]));
  assert.deepEqual(calls[2], ["exec", vm, "--", "rm", "-f", calls[0][4]]);
  assert(!JSON.stringify(calls).includes("synthetic-terminal-input"));
  assert(!JSON.stringify(calls).includes(Buffer.from(input).toString("base64")));
});

test("malformed terminal requests never reach Boat and malformed responses stay private", async () => {
  const terminal = "a".repeat(32);
  for (const data of [null, {}, { op: "exec" }, { op: "open", rows: 0 }, { op: "resize", terminal, cols: 501, rows: 20 },
    { op: "close", id: terminal }, { op: "input", terminal, input: "é".repeat(4097) }, { op: "input", terminal },
    { op: "read", terminal, offset: -1 }, { op: "read", terminal, offset: 0.1 }, { op: "read", terminal: "bad" }]) {
    await assert.rejects(inspect(assert.fail, vm, data), { status: 400 });
  }
  const boat = async () => JSON.stringify({ stdout: JSON.stringify({ output: "bad", message: "private" }) });
  await assert.rejects(inspect(boat, vm, { op: "read", terminal }), { status: 502, message: "Couldn’t inspect this machine." });
});
