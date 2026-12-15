import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("Boat binds the listener side in both directions and releases the SSH child on disconnect",
  { skip: process.platform === "win32", timeout: 20000 }, async t => {
    const dir = await mkdtemp(join(tmpdir(), "carbon-tunnel-"));
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
      server.close();
      await rm(dir, { recursive: true, force: true });
    });
    await writeFile(join(dir, "boat"), `#!${process.execPath}
const { spawn } = require("node:child_process");
spawn(process.execPath, ["-e", ${JSON.stringify(`
  const socket = require("node:net").connect(${server.address().port}, "127.0.0.1");
  socket.write(JSON.stringify(process.argv.slice(1)) + "\\n");
  socket.on("end", () => process.exit());
`)}, ...process.argv.slice(2)], { stdio: "ignore" });
`, { mode: 0o700 });
    const { HOME, PATH } = process.env;
    let tunnel;
    try {
      process.env.HOME = process.env.PATH = dir;
      ({ tunnel } = await import("./boat.mjs?fake-cli"));
    } finally {
      process.env.HOME = HOME;
      process.env.PATH = PATH;
    }
    async function check(remote, local, reverse, listener, destination, unexpected = false) {
      const signal = AbortSignal.timeout(5000);
      const ready = once(server, "connection", { signal });
      const child = tunnel("bx_sample", remote, local, reverse);
      let socket;
      try {
        [socket] = await ready;
        const [data] = await once(socket, "data", { signal });
        assert.deepEqual(JSON.parse(data), ["forward", "bx_sample", "--remote", String(destination),
          "--local", String(listener), "--bind", "127.0.0.1", ...reverse ? ["--reverse"] : []]);
        const closed = Promise.all([once(child, "exit", { signal }), once(socket, "end", { signal })]);
        if (unexpected) process.kill(child.pid, "SIGTERM");
        else assert(child.kill(reverse ? "SIGTERM" : "SIGKILL"));
        await closed;
        assert.equal(child.kill(), false);
      } finally {
        socket?.destroy();
        child.kill();
      }
    }
    await check(7412, 41001, true, 7412, 41001);
    await check(7317, 41002, false, 41002, 7317);
    await check(7412, 41003, true, 7412, 41003, true);
  });
