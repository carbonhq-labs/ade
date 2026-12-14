import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { boatDriver, checkout } from "./boat.mjs";
import { validateChanges } from "./taskChanges.mjs";

const machine = { kind: "task", provider: "bx_fixture" };
const encode = text => text === null ? null : Buffer.from(text).toString("base64");
const change = (path, after, before = null) => ({ path, content: encode(after), original: encode(before) });

function localBoat(env) {
  return async (op, vm, ...args) => {
    assert.equal(op, "exec");
    assert.equal(vm, machine.provider);
    assert.equal(args[0], "--timeout");
    assert(Number(args[1]) <= 120);
    const [bin, ...argv] = args.slice(args.indexOf("--") + 1);
    const stdout = execFileSync(bin, argv, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return args.includes("--json") ? JSON.stringify({ stdout }) : stdout.trim();
  };
}

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "carbon-task-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const project = join(home, "project");
  mkdirSync(project);
  const git = (...args) => execFileSync("git", args, { cwd: project, encoding: "utf8" }).trim();
  const write = (path, contents) => writeFileSync(join(project, path), contents);
  git("init", "-q", "-b", "main");
  write(".gitignore", "ignored\n");
  write("remove.txt", "gone\n");
  write("edit.txt", "first\nbefore\nlast\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  const driver = boatDriver(undefined, localBoat({ HOME: home, PATH: process.env.PATH }));
  return { home, project, write, git, base, driver, read: () => driver.changes(machine, base) };
}

test("Boat captures all changes against the initial commit without altering the worktree or index", async t => {
  const { home, project, write, git, base, read } = fixture(t);
  assert.deepEqual(await read(), { changes: [], diff: "" });
  write("ignored", "not in Git");
  write("committed.md", "from a commit\n");
  git("add", "committed.md");
  git("commit", "-qm", "agent commit");
  write("edit.txt", "staged\n");
  git("add", "edit.txt");
  write("edit.txt", "first\nafter\nlast\n");
  rmSync(join(project, "remove.txt"));
  write("empty", "");
  write("new file", "café");
  const index = readFileSync(join(project, ".git/index"));
  const head = git("rev-parse", "HEAD");
  const result = await read();
  assert.deepEqual(result.changes, [
    change("committed.md", "from a commit\n"),
    change("edit.txt", "first\nafter\nlast\n", "first\nbefore\nlast\n"),
    change("empty", ""),
    change("new file", "café"),
    change("remove.txt", null, "gone\n"),
  ]);
  assert.match(result.diff, / first\n-before\n\+after\n last\n/);
  assert.match(result.diff, /\+café\n\\ No newline at end of file/);
  assert.deepEqual(readFileSync(join(project, ".git/index")), index);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(git("show", ":edit.txt"), "staged");
  assert.deepEqual(await read(), result);
  const copy = join(home, "copy");
  git("worktree", "add", "-q", "--detach", copy, base);
  execFileSync("git", ["apply", "--index", "-"], { input: result.diff, cwd: copy });
  for (const { path, content } of result.changes) {
    if (content === null) assert.throws(() => readFileSync(join(copy, path)), { code: "ENOENT" });
    else assert.equal(readFileSync(join(copy, path)).toString("base64"), content);
  }
});

test("the capture refuses the whole set on unsupported paths, metadata, binary or oversized files", async t => {
  const { project, write, read } = fixture(t);
  write("safe.txt", "ok");
  write(".env.local", "sensitive");
  await assert.rejects(read(), /unsafe paths/);
  rmSync(join(project, ".env.local"));
  symlinkSync("edit.txt", join(project, "link"));
  await assert.rejects(read(), /symlink/);
  rmSync(join(project, "link"));
  chmodSync(join(project, "edit.txt"), 0o755);
  await assert.rejects(read(), /mode changes/);
  chmodSync(join(project, "edit.txt"), 0o644);
  write("invalid", Buffer.from([0xff, 0]));
  await assert.rejects(read(), /regular text/);
  write("invalid", "x".repeat(210000));
  await assert.rejects(read(), /200 KB/);
});

test("the service only uses validated bytes, never a supplied diff or Git metadata", () => {
  const item = change("a", "a");
  const validate = (...changes) => validateChanges({ diff: "malicious", changes });
  assert.doesNotMatch(validate(item).diff, /malicious/);
  assert.deepEqual(validateChanges(validate(item)), validate(item));
  for (const path of ["../x", "x/../y", "/abs", "\\evil", ".git/config", ".github/workflows/run.yml",
    "token.env", "server.key", "client.pem", "credentials.json", "secrets/ok", "x/\0", "a\nb", "a//b"]) {
    assert.throws(() => validate(item, change(path, "test")), /unsafe paths/);
  }
  for (const file of [
    { ...item, content: "eA" }, { ...item, original: undefined }, { ...item, mode: "120000" },
    change("a", "same", "same"), change("a", null), change("a", "\0"), change("a", Buffer.from([255])),
    change("a", "-----BEGIN PRIVATE KEY-----"), change("a", "fine", "\0"),
  ]) assert.throws(() => validate(file));
  assert.throws(() => validate(item, change("A", "new")), /Conflicting/);
  assert.throws(() => validate(item, change("a/child", "new")), /Conflicting/);
  assert.throws(() => validate(change("one", "x".repeat(60000)), change("two", "y".repeat(60000))), /200 KB/);
  assert.throws(() => validate(change("one", "x".repeat(60000), "y".repeat(60000))), /200 KB/);
});

test("owner test commands stay in the project and return only a success flag", async t => {
  const { driver, project } = fixture(t);
  const command = `test -f edit.txt && printf "%s" "$(pwd)" > result; echo hidden; echo hidden >&2`;
  assert.equal(await driver.testTask(machine, command), true);
  assert.equal(readFileSync(join(project, "result"), "utf8"), project);
  assert.equal(await driver.testTask(machine, "echo passed; exit 7"), false);
  await assert.rejects(driver.testTask(machine, "\0"), /test command/);
  await assert.rejects(driver.changes(machine, "--bad-ref"), /base commit/);
});

test("a fresh clone and snapshot restore follow the remote default or explicit pushed branch", async t => {
  const { project, git, home, write, base } = fixture(t);
  const client = join(home, "client");
  mkdirSync(client);
  const env = { PATH: process.env.PATH, HOME: client, GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.${project}.insteadOf`, GIT_CONFIG_VALUE_0: "http://127.0.0.1:7412/repo.git" };
  async function clone(branch, restore = true) {
    let captured;
    let closed = false;
    const m = { branch, config: { restore }, onCheckout: async ref => {
      assert(closed);
      captured = ref;
    } };
    await checkout(localBoat(env), machine.provider, m, "owner/repo", { token: "fixture", finishClone() { closed = true; } });
    return captured;
  }
  assert.deepEqual(await clone("", false), { base: "main", baseSha: base });
  git("switch", "-qc", "next/default");
  write("edit.txt", "next");
  git("commit", "-qam", "move default");
  assert.deepEqual(await clone(""), { base: "next/default", baseSha: git("rev-parse", "HEAD") });
  assert.deepEqual(await clone("main"), { base: "main", baseSha: base });
  await assert.rejects(clone("missing"));
});
