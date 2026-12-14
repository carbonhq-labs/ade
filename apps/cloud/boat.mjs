import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { initialize, chat, rpc } from "./carbon.mjs";
import { runtime } from "./runtime.mjs";
import { proxy, verifyProvider } from "./proxy.mjs";
import { now } from "./store.mjs";
import { requireThat, Refusal, sizes } from "./plans.mjs";

const env = { HOME: process.env.HOME, PATH: process.env.PATH, BOAT_NO_UPDATE: "1" };
const home = "/home/user";

async function boat(...args) {
  const { stdout } = await promisify(execFile)("boat", args, { env, timeout: 150_000, maxBuffer: 1024 * 1024 })
    .catch(() => { throw new Refusal(502, "Boat couldn’t complete " + args[0] + ". Check Cloud capacity and access."); });
  return stdout.trim();
}
function tunnel(vm, remote, local, reverse = false) {
  const child = spawn("boat", ["forward", vm, "--remote", String(remote), "--local", String(local),
    "--bind", "127.0.0.1", ...(reverse ? ["--reverse"] : [])], { env, stdio: ["pipe","ignore","ignore"] });
  child.on("error", () => child.kill());
  return child;
}
async function availablePort() {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

export async function availableSizes() {
  const { machineTypes } = JSON.parse(await boat("limits", "--json"));
  const available = sizes.filter(s => machineTypes.some(m => m.type === s.id && m.available));
  requireThat(available.length, "No supported Boat machine sizes available.");
  return available;
}

export function boatDriver(forward) {
  const connections = new Map();
  function disconnect(id) {
    const conn = connections.get(id);
    conn?.gateway.close();
    conn?.incoming?.kill();
    conn?.outgoing?.kill();
    connections.delete(id);
  }
  async function start(m, repo, deadline, credential, save, github) {
    requireThat(credential(), "The owner must connect this provider first.", 409);
    const ttl = String(deadline - now());
    let vm = m.provider;
    if (!vm) {
      const out = await boat("new", "--type", m.size, "--ttl", ttl, "--visibility", "private",
        "--no-monitoring", "--no-env", "--label", "carbon_cloud=" + m.id, "--json");
      vm = out.split("\n").map(line => JSON.parse(line)).find(event => event.event === "ready")?.id;
      requireThat(/^bx_[\w]+$/.test(vm), "Boat did not return a machine.", 502);
      save(vm);
    } else {
      await boat("resume", vm, "--ttl", ttl);
    }
    const gateway = await proxy(credential, deadline, forward, m.modelProvider,
      repo && !m.session ? { repo, credential: github } : null);
    const agent = runtime(m, gateway.token);
    const conn = { gateway, home };
    connections.set(m.id, conn);
    conn.outgoing = tunnel(vm, gateway.port, 7412, true);
    const path = repo ? home + "/project" : null;
    if (!m.session) {
      await boat("exec", vm, "--timeout", "120", "--", "sh", "-ec", `
        curl -fsSL https://carbonhq.sh/install.sh -o /tmp/install-carbon.sh
        CARBON_UPDATING=1 sh /tmp/install-carbon.sh >/dev/null 2>&1
        test -x "$HOME/.local/bin/carbon-serve"
        ${agent.install}
        if test -n "$1"; then
          GIT_TERMINAL_PROMPT=0 git -c http.extraHeader="Authorization: Bearer ${gateway.token}" clone -- http://127.0.0.1:7412/repo.git "$HOME/project"
          git -C "$HOME/project" remote set-url origin "https://github.com/$1.git"
        fi
      `, "carbon", repo ?? "");
      gateway.finishClone();
    }
    await boat("exec", vm, "--detach", agent.launch);
    const raw = await boat("exec", vm, "--json", "--", "sh", "-ec", `
      for i in $(seq 1 40); do
        if test -s "$HOME/.carbon/serve-token" && python3 -c 'import socket; socket.create_connection(("127.0.0.1",7412),1)'; then
          cat "$HOME/.carbon/serve-token"; exit
        fi
        sleep 0.5
      done
      exit 1`);
    conn.token = JSON.parse(raw).stdout.trim();
    requireThat(/^[a-f0-9]{64}$/.test(conn.token), "Couldn’t authenticate the machine.", 502);
    conn.port = await availablePort();
    conn.incoming = tunnel(vm, 7317, conn.port);
    for (let i = 0; i < 40; i++) {
      if (await rpc(conn, "atom_list").then(() => true, () => false)) break;
      await wait(250);
    }
    const session = await initialize(conn, m, path);
    return session;
  }
  async function stop(m, remove) {
    disconnect(m.id);
    if (remove) {
      if (m.provider) await boat("delete", m.provider, "--yes");
      else await boat("delete", "--label", "carbon_cloud=" + m.id, "--yes");
    } else {
      const { sandbox } = JSON.parse(await boat("info", m.provider, "--json"));
      if (sandbox.state !== "stopped") await boat("stop", m.provider, "--yes");
    }
  }
  return {
    start, stop, requiresModel: true, verify: verifyProvider,
    forget: disconnect,
    connected(id) {
      const conn = connections.get(id);
      return !!conn && [conn.incoming, conn.outgoing].every(proc => proc?.exitCode === null && !proc.signalCode);
    },
    chat: (m, prompt, task) => chat(connections.get(m.id), m, prompt, task),
    close() { for (const id of connections.keys()) disconnect(id); },
  };
}
