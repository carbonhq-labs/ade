import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  linkSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { captureArtifact } from "./artifactCapture.mjs";
import { Refusal } from "./plans.mjs";

const vm = "bx_fixture";
const gateway = "synthetic-guest-authorization";
const serve = "b".repeat(64);
const failure = { status: 502, message: "Couldn’t capture this project file." };
const limit = 8 * 1024 * 1024;
const page = 704 * 1024;

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "carbon-artifact-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const project = join(home, "project");
  mkdirSync(project);
  mkdirSync(join(home, ".carbon"));
  writeFileSync(join(home, ".carbon-gateway"), gateway);
  writeFileSync(join(home, ".carbon/serve-token"), serve + "\n");
  const write = (name, data) => writeFileSync(join(project, name), data);
  const calls = [];
  async function boat(...args) {
    calls.push(args);
    assert.deepEqual(args.slice(0, 10), [
      "exec", vm, "--timeout", "10", "--json", "--", "/usr/bin/python3", "-I", "-S", "-c",
    ]);
    const { stdout } = await promisify(execFile)(args[6], args.slice(7), {
      env: { HOME: home }, cwd: project, timeout: 5000,
    });
    const result = JSON.stringify({ stdout, exitCode: 0 });
    assert(Buffer.byteLength(result) <= 1024 * 1024);
    return result;
  }
  const run = path => captureArtifact(boat, vm, path);
  return { home, project, write, calls, boat, run };
}

test("capture returns exact binary bytes through bounded exec pages without guest copies or file data in argv", async t => {
  const { run, calls, project, home, write } = fixture(t);
  mkdirSync(join(project, "out"));
  const name = "out/data [1].bin";
  const data = Buffer.alloc(limit, Buffer.from([0, 255, 128, 10, 13, 42]));
  const marker = "Synthetic sample for byte comparison";
  data.write(marker, page - 8);
  write(name, data);
  assert.deepEqual(await run(name), data);
  assert.equal(calls.length, Math.ceil(limit / page));
  const args = calls.flat();
  for (const value of [gateway, serve, marker, Buffer.from(marker).toString("base64")]) {
    assert(!args.some(arg => arg.includes(value)));
  }
  assert.deepEqual(readdirSync(home).sort(), [".carbon", ".carbon-gateway", "project"]);
  assert.deepEqual(readdirSync(project), ["out"]);
  assert.deepEqual(readdirSync(join(project, "out")), ["data [1].bin"]);
  for (const length of [0, 1, 2, page, page + 1]) {
    const bytes = Buffer.alloc(length, 0x80);
    write(name, bytes);
    assert.deepEqual(await run(name), bytes);
  }
  write(name, Buffer.alloc(limit + 1));
  await assert.rejects(run(name), { status: 400, message: "Choose a file up to 8 MiB." });
});

test("invalid paths and sensitive names are refused before reaching Boat", async t => {
  const { run, calls } = fixture(t);
  for (const name of [null, 3, {}, "", " ", "/root", "~/project/f", "../f", "x/../f", "x//f", "x/", "x\\f",
    "node_modules/f", ".git/config", "x/.env", ".hidden", "x/./f", "x/\0", "x/y\n", "x/y.", "x/y ",
    "x/a;touch f", "x/`id`", "x/$(id)", "a".repeat(161), "dir/".repeat(128) + "f",
    "my.credentials.json", "token.txt", "my-secret/file", "keys.pfx", "id_rsa", "ghp_" + "A".repeat(20)]) {
    await assert.rejects(run(name), { status: 400 });
  }
  assert.equal(calls.length, 0);
});

test("directories, FIFOs, hardlinks and symlinks at any depth cannot supply a file", async t => {
  const { run, write, home, project } = fixture(t);
  write("real", "hello");
  writeFileSync(join(home, "outside"), "not in checkout");
  mkdirSync(join(project, "dir"));
  symlinkSync(home, join(project, "dir/link"));
  symlinkSync("../outside", join(project, "link"));
  linkSync(join(project, "real"), join(home, "copy"));
  execFileSync("mkfifo", [join(project, "pipe")]);
  for (const name of ["dir", "dir/link/outside", "link", "real", "missing", "pipe"]) {
    await assert.rejects(run(name), { status: 400 });
  }
  write("safe", "hello");
  renameSync(project, join(home, "original"));
  symlinkSync("original", project);
  await assert.rejects(run("safe"), { status: 400 });
});

test("swapping a containing directory while the file is open invalidates the capture", async t => {
  const { boat, write, project } = fixture(t);
  mkdirSync(join(project, "out"));
  write("out/data", "first");
  const capture = captureArtifact((...args) => {
    args[10] = `import os
original = os.open
def swap(name, *args, **kwargs):
    fd = original(name, *args, **kwargs)
    if name == "data":
        os.rename("out", "moved")
        os.symlink("moved", "out")
    return fd
os.open = swap
` + args[10];
    return boat(...args);
  }, vm, "out/data");
  await assert.rejects(capture, { status: 409 });
});

test("screen the whole file inside the guest, including credentials straddling pages and private machine tokens", async t => {
  const { run, write, home, boat } = fixture(t);
  for (const text of ["-----BEGIN RSA PRIVATE KEY-----", "ghp_" + "A".repeat(20), "OPENAI_API_KEY=synthetic-example",
    'client_secret: "synthetic-example"', "Bearer synthetic-example", gateway, serve]) {
    write("data", Buffer.concat([Buffer.alloc(page - 5), Buffer.from(text), Buffer.from([0xff])]));
    const capture = captureArtifact(async (...args) => {
      const raw = await boat(...args);
      assert.deepEqual(JSON.parse(JSON.parse(raw).stdout), { error: "path" });
      return raw;
    }, vm, "data");
    await assert.rejects(capture, { status: 400 });
  }
  write("data", "safe");
  const file = join(home, ".carbon-gateway");
  rmSync(file);
  await assert.rejects(run("data"), { status: 400 });
  symlinkSync("project/data", file);
  await assert.rejects(run("data"), { status: 400 });
});

test("capture rejects a rewrite, an identical replacement inode, or a new link between pages", async t => {
  const { boat, write, project } = fixture(t);
  for (const change of ["rewrite", "replace", "link"]) {
    const bytes = Buffer.alloc(page + 1);
    write("data", bytes);
    let calls = 0;
    const capture = captureArtifact(async (...args) => {
      const raw = await boat(...args);
      if (++calls === 1) {
        if (change === "rewrite") {
          bytes[0] = 1;
          write("data", bytes);
        } else if (change === "replace") {
          write("new", bytes);
          renameSync(join(project, "new"), join(project, "data"));
        } else {
          linkSync(join(project, "data"), join(project, "other"));
        }
      }
      return raw;
    }, vm, "data");
    await assert.rejects(capture, { status: change === "link" ? 400 : 409 });
    assert.equal(calls, 2);
  }
});

test("malformed, oversized, corrupt and failed replies never disclose guest errors or return partial data", async () => {
  const reply = data => ({
    identity: "0".repeat(64), size: data.length, offset: 0,
    sha256: createHash("sha256").update(data).digest("hex"), content: data.toString("base64"),
  });
  const valid = reply(Buffer.from("x"));
  const raw = (data, exitCode = 0) => JSON.stringify({ stdout: JSON.stringify(data), exitCode });
  const privateError = "synthetic private output";
  for (const response of [undefined, privateError, raw(null), raw({ error: privateError }), raw(valid, 1),
    JSON.stringify({ stdout: JSON.stringify(valid), stderr: privateError }),
    raw(valid) + " ".repeat(1024 * 1024), JSON.stringify({ stdout: privateError }),
    ...[{ identity: null }, { sha256: "f".repeat(64) }, { size: limit + 1 }, { size: -1 }, { size: 1.2 },
      { offset: 1 }, { content: "eB==" }, { content: "eA=!" }, { content: "YQ==" }, { content: "" },
      { content: 3 }, { error: privateError }].map(override => raw({ ...valid, ...override }))]) {
    await assert.rejects(captureArtifact(async () => response, vm, "data"), failure);
  }
  await assert.rejects(captureArtifact(async () => { throw new Refusal(400, privateError); }, vm, "data"), failure);
  let calls = 0;
  await assert.rejects(captureArtifact(async () => {
    if (++calls === 2) throw new Error(privateError);
    return raw({ ...reply(Buffer.alloc(page)), size: page + 1 });
  }, vm, "data"), failure);
  assert.equal(calls, 2);
  const secret = raw(reply(Buffer.from("API_KEY=synthetic-example")));
  await assert.rejects(captureArtifact(async () => secret, vm, "data"), { status: 400 });
});
