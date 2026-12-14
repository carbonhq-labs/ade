import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
async function upload(vm, file, content) {
  const dir = await mkdtemp(join(tmpdir(), "carbon-cloud-"));
  try {
    const path = join(dir, file);
    await writeFile(path, content, { mode: 0o600 });
    await boat("files", "put", vm, path, home + "/" + file);
  } finally { await rm(dir, { recursive: true, force: true }); }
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
  return sizes.map(s => ({ ...s, available: available.includes(s) && s.available !== false }));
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
    requireThat(await credential(), "The owner must connect this provider first.", 409);
    const ttl = String(deadline - now());
    const config = m.config;
    let vm = m.provider;
    if (!vm) {
      const out = await boat("new", "--type", m.size, "--ttl", ttl, "--visibility", "private",
        ...(config?.restore ? ["--from", config.snapshot] : []),
        "--no-monitoring", "--no-env", "--label", "carbon_cloud=" + m.id, "--json");
      vm = out.split("\n").map(line => JSON.parse(line)).find(event => event.event === "ready")?.id;
      requireThat(/^bx_[\w]+$/.test(vm), "Boat did not return a machine.", 502);
      await save(vm);
    } else {
      await boat("resume", vm, "--ttl", ttl);
    }
    const gateway = await proxy(credential, deadline, forward, m.modelProvider,
      repo && !m.session ? { repo, credential: github } : null);
    const agent = runtime(m, gateway.token);
    const conn = { gateway, home };
    connections.set(m.id, conn);
    conn.outgoing = tunnel(vm, gateway.port, 7412, true);
    const path = m.project ? home + "/project" : null;
    if (!m.session) {
      await boat("exec", vm, "--timeout", "120", "--", "sh", "-ec", `
        curl -fsSL https://carbonhq.sh/install.sh -o /tmp/install-carbon.sh
        CARBON_UPDATING=1 sh /tmp/install-carbon.sh >/dev/null 2>&1
        test -x "$HOME/.local/bin/carbon-serve"
        ${agent.install}
        if test -n "$1"; then
          export GIT_TERMINAL_PROMPT=0
          if test "$3" = restore; then
            git -C "$HOME/project" -c http.extraHeader="Authorization: Bearer ${gateway.token}" fetch http://127.0.0.1:7412/repo.git "\${2:-HEAD}"
            git -C "$HOME/project" reset --hard FETCH_HEAD
          else
            git -c http.extraHeader="Authorization: Bearer ${gateway.token}" clone -- http://127.0.0.1:7412/repo.git "$HOME/project"
            if test -n "$2"; then git -C "$HOME/project" checkout -B "$2" "refs/remotes/origin/$2"; fi
          fi
          git -C "$HOME/project" remote set-url origin "https://github.com/$1.git"
        fi
      `, "carbon", repo ?? "", m.branch ?? "", config?.restore ? "restore" : "fresh");
      gateway.finishClone();
      if (m.project && !repo && !config?.restore) {
        await boat("exec", vm, "--", "mkdir", "-p", path);
        if (config?.files) {
          await upload(vm, ".carbon-copy", JSON.stringify(config.files));
          await boat("exec", vm, "--", "python3", "-c", `from pathlib import Path
import base64,json
source = Path.home() / ".carbon-copy"
root = (Path.home() / "project").resolve()
for f in json.loads(source.read_text()):
    target = (root / f["path"]).resolve()
    target.relative_to(root)
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as out:
        out.write(base64.b64decode(f["content"], validate=True))
source.unlink()`);
        }
      }
      if (config && !config.restore) {
        if (config.setup) {
          await upload(vm, ".carbon-setup", config.setup);
          await boat("exec", vm, "--timeout", "120", "--", "sh", "-ec", 'cd "$HOME/project" && bash -e "$HOME/.carbon-setup" && rm "$HOME/.carbon-setup"');
        }
        // Capture dependencies before introducing personal variables, MCP or chat history.
        if (config.snapshot) {
          await boat("snapshot", vm, config.snapshot);
          await config.builtSnapshot();
        }
      }
      if (config) {
        await upload(vm, ".carbon-env", JSON.stringify(config.variables));
        await upload(vm, ".carbon-startup", config.startup);
      }
    }
    const launch = `if test -f "$HOME/.carbon-env"; then
      cd "$HOME/project"
      exec python3 -c 'import json,os,sys,subprocess
os.environ.update(json.load(open(os.path.expanduser("~/.carbon-env"))))
subprocess.run(["bash","-e",os.path.expanduser("~/.carbon-startup")],check=True)
os.execl("/bin/sh","sh","-ec",sys.argv[1])' "$1"
    else exec /bin/sh -ec "$1"; fi`;
    await boat("exec", vm, "--detach", "--", "sh", "-ec", launch, "carbon", agent.launch);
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
