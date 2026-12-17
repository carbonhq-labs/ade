import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const base = realpathSync(mkdtempSync(join(tmpdir(), "carbon-standalone-")));
const binary = fileURLToPath(new URL("../src-tauri/target/debug/carbon-serve", import.meta.url));
const children = [];
const sockets = [];
const legacy = { id: "legacy-managed", name: "Retired managed machine", url: "cloud://old-machine", futureField: { keep: true } };
const userManaged = { id: "cloud-user", name: "User machine", url: "wss://user.example", off: true };
const ssh = { id: "ssh-user", name: "SSH machine", url: "", ssh: { dest: "me@host.example" }, off: true };

async function start(name) {
  const home = join(base, name);
  mkdirSync(home);
  if (name === "local") writeFileSync(join(home, "servers.json"), JSON.stringify([legacy, userManaged, ssh]));
  const child = spawn(binary, ["--port", "0"], {
    env: { ...process.env, CARBON_HOME: home, CARBON_NO_ANALYTICS: "1", CARBON_LOCAL_GUEST: "1" },
    stdio: ["pipe", "ignore", "pipe"],
  });
  children.push(child);
  await new Promise((resolve, reject) => {
    let log = "";
    const timer = setTimeout(() => reject(Error("Server startup timed out")), 15000);
    child.on("error", error => { clearTimeout(timer); reject(error); });
    child.stderr.on("data", data => {
      log += data;
      if (log.includes("carbon-serve listening")) { clearTimeout(timer); resolve(); }
    });
    child.on("exit", code => { clearTimeout(timer); reject(Error("Server exited: " + code)); });
  });
  const port = Number(readFileSync(join(home, "serve-port"), "utf8").split("\n")[0]);
  const token = readFileSync(join(home, "serve-token"), "utf8").trim();
  const url = `ws://127.0.0.1:${port}`;
  const ws = new WebSocket(url);
  sockets.push(ws);
  const pending = new Map();
  let sequence = 0;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error("Server handshake timed out")), 10000);
    ws.onopen = () => ws.send(JSON.stringify({ v: 1, token }));
    ws.onerror = error => { clearTimeout(timer); reject(error); };
    ws.onmessage = event => {
      const frame = JSON.parse(event.data);
      if (frame.v === 1) { clearTimeout(timer); resolve(); }
      if (frame.err && !frame.id) { clearTimeout(timer); reject(Error(frame.err)); }
      if (frame.id && pending.has(frame.id)) {
        pending.get(frame.id)(frame);
        pending.delete(frame.id);
      }
    };
  });
  function call(cmd, args = {}) {
    return new Promise((resolve, reject) => {
      const id = String(++sequence);
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error(cmd + " timed out"));
      }, 20000);
      pending.set(id, frame => {
        clearTimeout(timer);
        if ("err" in frame) reject(Error(JSON.stringify(frame.err)));
        else resolve(frame.ok);
      });
      ws.send(JSON.stringify({ id, cmd, args }));
    });
  }
  return { home, url, token, call };
}

function orchestrate(home, request) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(join(home, "carbon.sock"));
    let data = "";
    socket.setTimeout(20000, () => { socket.destroy(); reject(Error("CLI socket timed out")); });
    socket.on("error", reject);
    socket.on("connect", () => socket.write(JSON.stringify({ v: 43, ...request }) + "\n"));
    socket.on("data", chunk => {
      data += chunk;
      if (!data.includes("\n")) return;
      socket.end();
      const response = JSON.parse(data.split("\n")[0]);
      if (response.status === "error") reject(Error(response.message));
      else resolve(response);
    });
  });
}

try {
  const local = await start("local");
  const remote = await start("remote");
  assert.deepEqual(await local.call("list_projects"), []);
  const project = join(base, "project");
  mkdirSync(project);
  execFileSync("git", ["init", "-q", project]);
  const projects = await local.call("add_project", { path: project });
  assert(projects.some(p => p.path === project));
  assert((await local.call("list_projects")).some(p => p.path === project));
  const accounts = await local.call("agent_accounts", { cwd: project });
  assert(Array.isArray(accounts));
  console.log("PASS isolated startup, local project attach/list, agent account discovery");

  for (const cmd of ["prepare_cloud", "managed_capture", "managed_install"]) {
    await assert.rejects(local.call(cmd), /unknown command/);
  }
  console.log("PASS removed provisioning and hosted continuation commands are unavailable");

  await orchestrate(local.home, { cmd: "add_server", name: "test-remote", address: remote.url, token: remote.token });
  const listed = await orchestrate(local.home, { cmd: "list_servers" });
  const listing = JSON.stringify(listed);
  assert(listing.includes("test-remote"));
  assert(listing.includes("cloud-user"));
  assert(listing.includes("ssh-user"));
  assert(!listing.includes("legacy-managed"));
  const stored = JSON.parse(readFileSync(join(local.home, "servers.json"), "utf8"));
  assert.deepEqual(stored.find(row => row.id === legacy.id), legacy);
  await orchestrate(local.home, { cmd: "on_machine", machine: "test-remote", request: { cmd: "list_sessions" } });
  console.log("PASS token-authenticated user-managed server add/list and forwarded CLI request");
  console.log("PASS legacy managed rows stay hidden and survive saves; SSH and user-managed rows remain visible");
} finally {
  for (const ws of sockets) ws.close();
  await Promise.all(children.map(child => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    return exited;
  }));
  rmSync(base, { recursive: true, force: true });
}
