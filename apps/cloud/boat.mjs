import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import * as carbon from "./carbon.mjs";
import { checkGateway, probeServer, runtime } from "./runtime.mjs";
import { proxy, verifyProvider } from "./proxy.mjs";
import { now, secret } from "./store.mjs";
import { requireThat, Refusal, sizes } from "./plans.mjs";
import { captureChanges } from "./taskChanges.mjs";

const env = { HOME: process.env.HOME, PATH: process.env.PATH, BOAT_NO_UPDATE: "1" };
const home = "/home/user";
const maxSeconds = 30 * 86400;

async function runBoat(...args) {
  const { stdout } = await promisify(execFile)("boat", args, { env, timeout: 150_000, maxBuffer: 1024 * 1024 })
    .catch(() => { throw new Refusal(502, "Boat couldn’t complete " + args[0] + ". Check Cloud capacity and access."); });
  return stdout.trim();
}
async function upload(boat, vm, file, content) {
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
  const { machineTypes } = JSON.parse(await runBoat("limits", "--json"));
  const available = sizes.filter(s => machineTypes.some(m => m.type === s.id && m.available));
  requireThat(available.length, "No supported Boat machine sizes available.");
  return sizes.map(s => ({ ...s, available: available.includes(s) && s.available !== false }));
}

export async function checkout(boat, vm, m, repo, gateway) {
  const raw = await boat("exec", vm, "--timeout", "120", "--json", "--", "sh", "-ec", `
    export GIT_TERMINAL_PROMPT=0
    url=http://127.0.0.1:7412/repo.git
    branch=$2
    if test "$3" = restore; then
      cd "$HOME/project"
      if test -z "$branch"; then
        branch=$(git -c http.extraHeader="Authorization: Bearer $4" ls-remote --symref "$url" HEAD |
          awk '$1=="ref:" && $3=="HEAD" {sub("^refs/heads/", "", $2); print $2}')
      fi
      git check-ref-format "refs/heads/$branch"
      git -c http.extraHeader="Authorization: Bearer $4" fetch -q --no-tags "$url" "+refs/heads/$branch:refs/remotes/origin/$branch"
      git checkout -qf -B "$branch" "refs/remotes/origin/$branch"
    else
      git -c http.extraHeader="Authorization: Bearer $4" clone -q -- "$url" "$HOME/project"
      cd "$HOME/project"
      if test -n "$branch"; then git checkout -q -B "$branch" "refs/remotes/origin/$branch"; fi
    fi
    git remote set-url origin "https://github.com/$1.git"
    ${m.onCheckout ? "git symbolic-ref HEAD; git rev-parse --verify HEAD^{commit}" : ""}
  `, "carbon", repo, m.branch ?? "", m.config?.restore ? "restore" : "fresh", gateway.token);
  gateway.finishClone();
  if (m.onCheckout) {
    const match = /^refs\/heads\/([^\s\x00-\x1f]{1,240})\n([a-f0-9]{40})\n?$/.exec(JSON.parse(raw).stdout);
    requireThat(match && (!m.branch || match[1] === m.branch), "Couldn’t identify the task’s pushed branch.", 502);
    await m.onCheckout({ base: match[1], baseSha: match[2] });
  }
}

function machineId(m) {
  requireThat(/^bx_[\w]+$/.test(m.provider), "Resume this machine first.", 409);
  return m.provider;
}

function remaining(deadline) {
  const seconds = deadline - now();
  requireThat(Number.isSafeInteger(deadline) && seconds > 0 && seconds <= maxSeconds, "Invalid machine deadline.", 409);
  return String(seconds);
}

function processId(pid) {
  requireThat((typeof pid === "string" || typeof pid === "number") &&
    /^[1-9]\d*$/.test(pid) && Number.isSafeInteger(Number(pid)), "Invalid Boat process.", 502);
  return String(pid);
}

export function boatDriver(forward, boat = runBoat, openTunnel = tunnel, api = carbon) {
  const connections = new Map();
  function taskVM(m) {
    requireThat(m.kind === "task" && /^bx_[\w]+$/.test(m.provider), "Resume this Cloud task first.", 409);
    return m.provider;
  }
  function disconnect(id) {
    const conn = connections.get(id);
    conn?.gateway.close();
    conn?.incoming?.kill();
    conn?.outgoing?.kill();
    connections.delete(id);
  }
  function connected(id) {
    const conn = connections.get(id);
    return !!conn && [conn.incoming, conn.outgoing].every(proc => proc?.exitCode === null && !proc.signalCode);
  }
  async function connect(m, vm, credential, deadline, startup) {
    disconnect(m.id);
    const clone = startup?.repo && !m.session ? { repo: startup.repo, credential: startup.github, token: secret() } : null;
    const gateway = await proxy(credential, deadline, forward, m.modelProvider, clone, m.gatewayToken);
    const conn = { gateway, home, deadline };
    connections.set(m.id, conn);
    try {
      conn.outgoing = openTunnel(vm, 7412, gateway.port, true);
      const path = m.project ? home + "/project" : null;
      if (startup) await prepare(m, vm, clone, gateway, path);
      await attach(m, vm, conn);
      return m.session ?? await api.initialize(conn, m, path);
    } catch (error) {
      disconnect(m.id);
      throw error;
    }
  }
  async function attach(m, vm, conn) {
    const raw = await boat("exec", vm, "--json", "--", "python3", "-c", checkGateway);
    const [token, probe] = JSON.parse(raw).stdout.trim().split(" ");
    requireThat(/^[a-f0-9]{64}$/.test(token) && probe === conn.gateway.probe, "Couldn’t authenticate the machine.", 502);
    conn.token = token;
    conn.port = await availablePort();
    conn.incoming = openTunnel(vm, 7317, conn.port);
    for (let i = 0; i < 40 && connected(m.id) && now() < conn.deadline; i++) {
      if (await api.rpc(conn, "atom_list").then(() => true, () => false)) return;
      await wait(250);
    }
    throw new Refusal(502, "Cloud couldn’t reach Carbon on this machine.");
  }
  async function reconnect(m, credential) {
    const vm = machineId(m);
    remaining(m.deadline);
    requireThat(m.session && m.gatewayToken && await credential(), "Machine connection unavailable.", 409);
    return connect(m, vm, credential, m.deadline);
  }
  async function start(m, repo, deadline, credential, save, github) {
    requireThat(await credential(), "The owner must connect this provider first.", 409);
    const ttl = remaining(deadline);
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
      requireThat(m.session, "Machine setup is incomplete.", 409);
      await boat("resume", machineId(m), "--ttl", ttl);
    }
    if (!m.gatewayToken) Object.defineProperty(m, "gatewayToken", { value: secret() });
    return connect(m, vm, credential, deadline, { repo, github });
  }
  async function prepare(m, vm, clone, gateway, path) {
    const config = m.config;
    const agent = runtime(m);
    if (!m.session) {
      await boat("exec", vm, "--timeout", "120", "--", "sh", "-ec", `
        curl -fsSL https://carbonhq.sh/install.sh -o /tmp/install-carbon.sh
        CARBON_UPDATING=1 sh /tmp/install-carbon.sh >/dev/null 2>&1
        test -x "$HOME/.local/bin/carbon-serve"
        ${agent.install}
      `);
      if (clone) await checkout(boat, vm, m, clone.repo, { token: clone.token, finishClone: gateway.finishClone });
      if (m.project && !clone && !config?.restore) {
        await boat("exec", vm, "--", "mkdir", "-p", path);
        if (config?.files) {
          await upload(boat, vm, ".carbon-copy", JSON.stringify(config.files));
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
          await upload(boat, vm, ".carbon-setup", config.setup);
          await boat("exec", vm, "--timeout", "120", "--", "sh", "-ec", 'cd "$HOME/project" && bash -e "$HOME/.carbon-setup" && rm "$HOME/.carbon-setup"');
        }
        // Capture dependencies before introducing personal variables, MCP or chat history.
        if (config.snapshot) {
          await boat("snapshot", vm, config.snapshot);
          await config.builtSnapshot();
        }
      }
      if (config) {
        await upload(boat, vm, ".carbon-env", JSON.stringify(config.variables));
        await upload(boat, vm, ".carbon-startup", config.startup);
      }
    } else {
      const raw = await boat("exec", vm, "--json", "--", "python3", "-c", probeServer);
      const state = JSON.parse(raw).stdout.trim();
      if (state === "warm") return;
      requireThat(state === "cold", "Couldn’t check the machine.", 502);
    }
    await upload(boat, vm, ".carbon-gateway", gateway.token);
    const launch = `if test -f "$HOME/.carbon-env"; then
      cd "$HOME/project"
      exec python3 -c 'import json,os,sys,subprocess
os.environ.update(json.load(open(os.path.expanduser("~/.carbon-env"))))
subprocess.run(["bash","-e",os.path.expanduser("~/.carbon-startup")],check=True)
os.execl("/bin/sh","sh","-ec",sys.argv[1])' "$1"
    else exec /bin/sh -ec "$1"; fi`;
    await boat("exec", vm, "--detach", "--", "sh", "-ec", launch, "carbon", agent.launch);
  }
  async function providerInfo(m) {
    try {
      const { sandbox } = JSON.parse(await boat("info", machineId(m), "--json"));
      const deadline = Math.floor(Date.parse(sandbox.archiveAfter) / 1000);
      if (["stopped", "archived"].includes(sandbox.state)) return { state: "stopped", deadline };
      if (["ready", "idle", "running"].includes(sandbox.state)) return { state: "running", deadline };
    } catch {}
    return { state: "unknown" };
  }
  async function stop(m, remove) {
    disconnect(m.id);
    if (remove) {
      if (m.provider) await boat("delete", machineId(m), "--yes");
      else await boat("delete", "--label", "carbon_cloud=" + m.id, "--yes");
    } else {
      const before = await providerInfo(m);
      if (before.state === "stopped") return before.deadline;
      await boat("stop", machineId(m), "--yes");
      for (let i = 0; i < 10; i++) {
        if ((await providerInfo(m)).state === "stopped") return;
        await wait(500);
      }
      throw new Refusal(502, "Boat hasn’t confirmed the machine stopped.");
    }
  }
  return {
    start, stop, reconnect, connected, providerInfo, requiresModel: true, verify: verifyProvider,
    async renew(m, deadline) {
      await boat("extend", machineId(m), "--ttl", remaining(deadline));
      connections.get(m.id)?.gateway.renew(deadline);
    },
    async startJob(m, command, timeout) {
      requireThat(typeof command === "string" && command.trim() && command.length <= 16384 && !command.includes("\0"), "Check the command.");
      requireThat(Number.isSafeInteger(timeout) && timeout > 0 && timeout <= maxSeconds, "Check the timeout.");
      const raw = await boat("exec", machineId(m), "--detach", "--json", "--", "sh", "-ec", `
        cd "$HOME$1"
        exec timeout -s KILL "$2" bash -o pipefail -c '
          bash -eo pipefail -c -- "$1" </dev/null 2>&1 | { head -c 32768; tail -c 32768; }
        ' carbon "$3"`, "carbon", m.project ? "/project" : "", String(timeout), command);
      return processId(JSON.parse(raw).processId);
    },
    async jobStatus(m, pid) {
      const raw = await boat("exec", machineId(m), "--status", processId(pid), "--json");
      const { running, exitCode, stdout, stderr } = JSON.parse(raw);
      requireThat(typeof running === "boolean" && (exitCode == null || Number.isSafeInteger(exitCode)), "Invalid Boat command status.", 502);
      let output = [stdout, stderr].filter(Boolean).join("\n");
      const conn = connections.get(m.id);
      for (const key of [conn?.token, conn?.gateway.token, m.gatewayToken]) {
        if (key) output = output.replaceAll(key, "[redacted]");
      }
      return { running, exitCode: exitCode ?? null, output: Buffer.from(output).subarray(-32768).toString("utf8") };
    },
    async cancelJob(m, pid) {
      await boat("exec", machineId(m), "--kill", processId(pid), "--json");
    },
    changes: (m, baseSha) => captureChanges(boat, taskVM(m), baseSha),
    async testTask(m, command) {
      requireThat(typeof command === "string" && command.trim() && command.length <= 16384 && !command.includes("\0"), "Check the test command.");
      const result = await boat("exec", taskVM(m), "--timeout", "120", "--", "sh", "-ec",
        'cd "$HOME/project"; if bash -eo pipefail -c -- "$1" </dev/null >/dev/null 2>&1; then printf passed; else printf failed; fi',
        "carbon", command);
      return result === "passed";
    },
    forget: disconnect,
    pulse: m => api.pulse(connections.get(m.id), m),
    chat: (m, prompt, task, delivery) => api.chat(connections.get(m.id), m, prompt, task, delivery),
    control: (m, task, data) => api.control(connections.get(m.id), m, task, data),
    close() { for (const id of connections.keys()) disconnect(id); },
  };
}
