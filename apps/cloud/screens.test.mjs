import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { screen } from "./screens.mjs";

const vm = "bx_fixture";
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const desktop = { op: "desktop" };
const browser = { op: "browser", port: 3000, path: "/" };
const python = execFileSync("python3", ["-I", "-c", "import sys;print(sys.executable)"], { encoding: "utf8" }).trim();

function guest(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "carbon-screen-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tool = (name, script) => writeFileSync(join(dir, name),
    `#!${python}\nimport base64,os,sys\nfrom pathlib import Path\nimage=base64.b64decode("${png}")\n${script}`, { mode: 0o700 });
  const boat = async (...args) => {
    assert.deepEqual(args.slice(0, 3), ["exec", vm, "--timeout"]);
    assert(Number(args[3]) > 0 && Number(args[3]) <= 30);
    assert.deepEqual(args.slice(4, 9), ["--json", "--", "python3", "-I", "-c"]);
    const stdout = execFileSync(python, args.slice(7), {
      env: { PATH: dir, TMPDIR: dir, DISPLAY: ":17", PRIVATE_VALUE: "not for the browser" }, encoding: "utf8", timeout: 25_000,
    });
    return JSON.stringify({ stdout, stderr: "private", exitCode: 0 });
  };
  return { dir, tool, boat };
}

test("invalid operations, ports and non-local paths never reach the guest", async () => {
  let calls = 0;
  const boat = () => calls++;
  for (const data of [null, {}, { op: "capture" },
    ...[0, 65536, 7412, 7317, -1, "3000", 3000.5].map(port => ({ ...browser, port })),
    ...[null, "https://example.org", "//example.org", "/\\example.org", "/\0", "/\n", "/" + "a".repeat(2048)].map(path => ({ ...browser, path })),
  ]) await assert.rejects(screen(boat, vm, data), { status: 400 });
  assert.equal(calls, 0);
});

test("the browser runs in a clean temporary profile and gets a single literal loopback URL", async t => {
  const { dir, tool, boat } = guest(t);
  const server = createServer(socket => socket.destroy()).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const port = server.address().port;
  const path = "/app?q=$(echo+oops)&x='hello'#tab";
  tool("chromium", `
args = sys.argv[1:]
assert "--headless" in args and "--no-sandbox" not in args
assert "--user-data-dir=" + os.getcwd() + "/profile" in args
assert "--proxy-bypass-list=<-loopback>;http://127.0.0.1:${port}" in args
assert os.environ["HOME"] == os.getcwd() and "PRIVATE_VALUE" not in os.environ
assert args[-1] == ${JSON.stringify(`http://127.0.0.1:${port}${path}`)}
Path("profile").mkdir()
Path(next(a.split("=",1)[1] for a in args if a.startswith("--screenshot="))).write_bytes(image)
print("private")
`);
  assert.deepEqual(await screen(boat, vm, { op: "browser", port, path }), { png });
  assert.deepEqual(readdirSync(dir), ["chromium"]);
});

test("desktop captures the existing display and shrinks large images before returning them", async t => {
  const { tool, boat } = guest(t);
  tool("ffmpeg", `
if "x11grab" in sys.argv:
    assert sys.argv[sys.argv.index("-i")+1] == os.environ["DISPLAY"] == ":17"
    Path(sys.argv[-1]).write_bytes(b"x"*400000)
else:
    assert "-vf" in sys.argv
    Path(sys.argv[-1]).write_bytes(image)
`);
  assert.deepEqual(await screen(boat, vm, desktop), { png });
});

test("missing guest tools and failed captures give actionable refusals", async t => {
  const { tool, boat } = guest(t);
  await assert.rejects(screen(boat, vm, browser), /Install Chromium/);
  await assert.rejects(screen(boat, vm, desktop), /Install ffmpeg/);
  tool("scrot", "sys.exit(1)");
  await assert.rejects(screen(boat, vm, desktop), /X11 display/);
  tool("scrot", "Path(sys.argv[-1]).write_bytes(b'x'*400000)");
  await assert.rejects(screen(boat, vm, desktop), /too large/);
});

test("invalid, oversized and failed Boat replies never leak provider details", async () => {
  const huge = Buffer.from(png, "base64");
  huge.writeUInt32BE(0xffffffff, 16);
  for (const result of ["private", null, { stdout: png, exitCode: 1 }, { stdout: "constructor" },
    { stdout: huge.toString("base64") }, { stdout: png + "!" }, { stdout: Buffer.from("private").toString("base64") },
    { stdout: png.slice(0, 32) + "A".repeat(500000) + png.slice(32) }]) {
    await assert.rejects(screen(() => JSON.stringify(result), vm, desktop),
      { status: 502, message: "Couldn’t capture this screen. Try again." });
  }
  await assert.rejects(screen(() => { throw new Error("private"); }, vm, browser),
    { status: 502, message: "Couldn’t capture this screen. Try again." });
});

test("ffmpeg captures a real isolated X11 desktop", async t => {
  if (spawnSync("sh", ["-ec", "for cmd in Xvfb xvfb-run xauth ffmpeg; do command -v $cmd; done"]).status) {
    return t.skip("Xvfb and ffmpeg required");
  }
  const boat = async (...args) => {
    const stdout = execFileSync("xvfb-run", ["-a", "-s", "-screen 0 800x600x24", ...args.slice(6)],
      { env: { PATH: process.env.PATH }, encoding: "utf8", timeout: 25_000 });
    return JSON.stringify({ stdout });
  };
  const result = await screen(boat, vm, desktop);
  const bytes = Buffer.from(result.png, "base64");
  assert.equal(bytes.readUInt32BE(16), 800);
  assert.equal(bytes.readUInt32BE(20), 600);
});
