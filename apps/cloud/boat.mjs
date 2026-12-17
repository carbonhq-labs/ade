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
import { captureArtifact } from "./artifactCapture.mjs";
import { boatSetup, checkout } from "./boatSetup.mjs";
import { launchAgent } from "./boatSetupGuest.mjs";
import { inspect } from "./inspection.mjs";
import { crewReader } from "./crewReader.mjs";
import { screen } from "./screens.mjs";
import { portRelay } from "./portRelay.mjs";
import { hostedAllocation } from "./boatInventory.mjs";
import { checkWorkerLimits, checkTime, supervisedBoat } from "./boatWindow.mjs";

export { checkout };

const env = { HOME: process.env.HOME, PATH: process.env.PATH, BOAT_NO_UPDATE: "1" };
const home = "/home/user";
const maxSeconds = 30 * 86400;

async function runBoat(...args) {
  const timeout = args[0] === "snapshot" ? 900_000 : 150_000;
  const { stdout } = await promisify(execFile)("boat", args, { env, timeout, maxBuffer: 1024 * 1024 })
    .catch(error => {
      if (args[0] === "snapshot" && args[1] === "rm" &&
          /\b(?:saved_snapshot_not_found|saved snapshot (?:was )?not found)\b/i.test(`${error.stdout}\n${error.stderr}`)) return { stdout: "" };
      throw new Refusal(502, "Boat couldn’t complete " + args[0] + ". Check Cloud capacity and access.");
    });
  return stdout.trim();
}
async function upload(boat, vm, file, content, destination = home + "/" + file) {
  const dir = await mkdtemp(join(tmpdir(), "carbon-cloud-"));
  try {
    const path = join(dir, file);
    await writeFile(path, content, { mode: 0o600 });
    await boat("files", "put", vm, path, destination);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export function tunnel(vm, remote, local, reverse = false) {
  const listener = reverse ? remote : local;
  const destination = reverse ? local : remote;
  const group = process.platform !== "win32";
  const child = spawn("boat", ["forward", vm, "--remote", String(destination), "--local", String(listener),
    "--bind", "127.0.0.1", ...(reverse ? ["--reverse"] : [])], { env, detached: group, stdio: ["pipe","ignore","ignore"] });
  if (group && child.pid) {
    const stop = signal => {
      try { return process.kill(-child.pid, signal); }
      catch (error) {
        if (error.code !== "ESRCH") throw error;
        return false;
      }
    };
    child.kill = (signal = "SIGTERM") => {
      if (child.exitCode !== null || child.signalCode || child.killed) return false;
      child.killed = stop(signal);
      return child.killed;
    };
    child.once("exit", () => { if (!child.killed) stop("SIGTERM"); });
  }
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

export async function availableFleet(boat = runBoat, window, onLimit) {
  const limits = JSON.parse(await boat("limits", "--all", "--json"));
  if (window) await checkWorkerLimits(limits, window, false, onLimit);
  const { machineTypes, features } = limits;
  const available = sizes.filter(s => s.available !== false && (!window || s.id === "small") &&
    machineTypes.some(m => m.type === s.id && m.available === true));
  requireThat(available.length, "No supported Boat machine sizes available.");
  return {
    sizes: sizes.map(s => ({ ...s, available: available.includes(s) })),
    fleetLimits: limits.currentLimits,
    savedSnapshots: features?.some(f => f.key === "savedSnapshots" && f.available === true) ?? false,
  };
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

export function privateCleanupDriver(guard, config, teamId, reconcile, boat = runBoat) {
  const command = async (...args) => {
    await guard();
    return boat(...args);
  };
  const allocation = hostedAllocation(async (...args) => {
    const limits = JSON.parse(await command("limits", "--all", "--json"));
    requireThat(limits?.teamId === teamId, "Boat organization mismatch.", 503);
    return command(...args);
  }, config);
  return {
    verifyStopped: (id, provider) => allocation.verifyStop(id, provider, true),
    stop(m, remove) {
      requireThat(remove && m.state === "stopped", "Only stopped disk cleanup is available.", 409);
      return allocation.removeStopped(m.id, m.provider, reconcile);
    },
  };
}

export async function privateTaskDriver(guard, { boat = runBoat, forward = fetch, openTunnel = tunnel, api, github = fetch, onLimit } = {}, config) {
  const window = config.boatWindow;
  const fenced = (fn, cleanup = false) => async (...args) => {
    await guard();
    if (window && !cleanup) checkTime(window);
    return fn(...args);
  };
  const owned = fenced(boat, true);
  const allocation = hostedAllocation(owned, config);
  const alert = window && onLimit && fenced(onLimit);
  const command = window ? supervisedBoat(boat, guard, allocation, window, alert) : owned;
  const { sizes, fleetLimits } = await availableFleet(command, window, alert);
  if (config.delivery) {
    requireThat(["activeSandboxes", "creationRatePerMinute", "creationRequestsPerHour", "creationRequestsPerDay"]
      .every(key => Number.isSafeInteger(fleetLimits?.[key]) && fleetLimits[key] > 0), "Check Boat fleet limits.", 503);
  }
  const { start, stop, reconnect, connected, providerInfo, renew, forget, pulse, taskSignals, chat, close, changes, testTask, previewPort } =
    boatDriver(fenced(forward), command, fenced(openTunnel), api, allocation);
  return { start, stop, reconnect, connected, providerInfo, renew, forget, pulse, taskSignals, chat, close,
    ...config.delivery && { changes, testTask, previewPort },
    github: fenced(async (url, init) => {
      requireThat(new URL(url).origin === "https://api.github.com" && init.method === "GET" && init.redirect === "error",
        "Private GitHub access is read-only.", 403);
      return github(url, init);
    }),
    sizes, fleetLimits, operatingUntil: window?.end, requiresModel: true, requiresVerifiedLease: true, setup: true, reviewCheckout: true, savedSnapshots: false };
}

export function boatDriver(forward, boat = runBoat, openTunnel = tunnel, api = carbon, allocation) {
  const connections = new Map();
  const ports = portRelay(openTunnel, availablePort);
  function taskVM(m) {
    requireThat(m.kind === "task" && /^bx_[\w]+$/.test(m.provider), "Resume this Cloud task first.", 409);
    return m.provider;
  }
  function disconnect(id) {
    ports.disconnect(id);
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
    const gateway = await proxy(credential, deadline, forward, m.modelProvider, clone, m.gatewayToken, m.kind === "review");
    const conn = { gateway, home, deadline };
    connections.set(m.id, conn);
    try {
      conn.outgoing = await openTunnel(vm, 7412, gateway.port, true);
      const path = m.project ? home + "/project" : null;
      if (startup) {
        if (clone) await checkout(boat, vm, m, clone.repo, { token: clone.token, finishClone: gateway.finishClone });
        await upload(boat, vm, ".carbon-gateway", gateway.token);
        const launch = m.config ? ["python3", "-I", "-c", launchAgent, m.id, startup.launch] : ["sh", "-ec", startup.launch];
        await boat("exec", vm, "--detach", "--", ...launch);
      }
      await attach(m, vm, conn);
      if (m.session && !m.config?.previousServers) return m.session;
      return await api.initialize(conn, m, path);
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
    conn.incoming = await openTunnel(vm, 7317, conn.port);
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
    const config = m.config;
    if (!config?.build && !(m.session && (m.recoverCrew || m.recoverApi))) requireThat(await credential(), "The owner must connect this provider first.", 409);
    const ttl = remaining(deadline);
    const checkpoint = async () => {
      deadline = await config.checkpoint?.() ?? deadline;
      remaining(deadline);
    };
    function preflightFailed(error) {
      if (config?.restore && !m.session && !config.build) error.restoreFailed = true;
      throw error;
    }
    let vm = m.provider;
    let setup, plan;
    const agent = config?.build ? null : runtime(m);
    if (!vm) {
      const out = await boat("new", "--type", m.size, "--ttl", ttl, "--visibility", "private",
        ...(config?.restore ? ["--from", config.snapshot] : []),
        "--no-monitoring", "--no-env", "--label", "carbon_cloud=" + m.id,
        ...allocation ? ["--label", allocation.label(m.id)] : [], "--json").catch(preflightFailed);
      vm = out.split("\n").map(line => JSON.parse(line)).find(event => event.event === "ready")?.id;
      requireThat(/^bx_[\w]+$/.test(vm), "Boat did not return a machine.", 502);
      await save(vm);
    } else {
      requireThat(m.session && !config?.build, "Machine setup is incomplete.", 409);
      disconnect(m.id);
      await boat("resume", machineId(m), "--ttl", ttl);
      await m.beforeResume?.();
      const raw = await boat("exec", vm, "--json", "--", "python3", "-c", probeServer);
      const state = JSON.parse(raw).stdout.trim();
      if (state === "warm" && !config?.reload) {
        if (config?.restartPorts?.length) {
          const probe = `import socket, sys, json
def missing(port):
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(("127.0.0.1", int(port))) != 0
print(json.dumps([int(p) for p in sys.argv[1:] if missing(p)]))`;
          const result = await boat("exec", vm, "--json", "--", "python3", "-I", "-c", probe, ...config.restartPorts.map(String));
          const missing = JSON.parse(JSON.parse(result).stdout);
          const restart = config.restartPorts.filter(port => missing.includes(port));
          if (restart.length) await boatSetup(boat, vm, m, {
            upload: (...args) => upload(boat, vm, ...args), checkpoint, deadline: () => deadline,
          }).startup(restart);
        }
        return connect(m, vm, credential, deadline);
      }
      requireThat(state === "cold" || state === "warm", "Couldn’t check the machine.", 502);
    }
    if (config) {
      setup = boatSetup(boat, vm, m, {
        upload: (...args) => upload(boat, vm, ...args), openTunnel, forward, github, checkpoint, deadline: () => deadline,
      });
      if (m.session) await setup.reset();
      else plan = await setup.prepare(repo).catch(preflightFailed);
      if (plan) await setup.initialize(plan.scripts);
      if (config.build === "bake") return "build";
    }
    if (!m.session && agent) {
      const install = () => boat("exec", vm, "--timeout", "120", "--", "sh", "-ec", `
        curl -fsSL https://carbonhq.sh/install.sh -o /tmp/install-carbon.sh
        CARBON_UPDATING=1 sh /tmp/install-carbon.sh >/dev/null 2>&1
        test -x "$HOME/.local/bin/carbon-serve"
        ${agent.install}
      `);
      if (setup) await setup.phase("Install Carbon", install);
      else {
        await install();
        if (m.project && !repo) await boat("exec", vm, "--", "mkdir", "-p", home + "/project");
      }
    }
    if (plan?.info) await m.onCheckout?.(plan.info);
    await setup?.startup();
    if (config?.build) return "build";
    if (!m.gatewayToken) Object.defineProperty(m, "gatewayToken", { value: secret() });
    return connect(m, vm, credential, deadline, { repo: setup ? null : repo, github, launch: agent.launch });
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
  async function stop(m, remove, remember) {
    disconnect(m.id);
    if (remove) {
      if (allocation) await allocation.remove(m.id, m.provider, remember);
      else if (m.provider) await boat("delete", machineId(m), "--yes");
      else await boat("delete", "--label", "carbon_cloud=" + m.id, "--yes");
    } else {
      const before = await providerInfo(m);
      await allocation?.verifyStop(m.id, m.provider, before.state === "stopped");
      if (before.state === "stopped") return before.deadline;
      await boat("stop", machineId(m), "--yes");
      for (let i = 0; i < 10; i++) {
        if ((await providerInfo(m)).state === "stopped") {
          await allocation?.verifyStop(m.id, m.provider, true);
          return;
        }
        await wait(500);
      }
      throw new Refusal(502, "Boat hasn’t confirmed the machine stopped.");
    }
  }
  return {
    start, stop, reconnect, connected, providerInfo, requiresModel: true, meteredStarts: true, verify: verifyProvider, setup: true, reviewCheckout: true,
    reader: (m, data) => crewReader(boat, machineId(m), { ...data, provider: m.modelProvider },
      (...args) => upload(boat, machineId(m), ...args)),
    async captureArtifact(m, path) {
      const conn = connections.get(m.id);
      requireThat(conn && connected(m.id), "Reconnect to the machine first.", 409);
      const bytes = await captureArtifact(boat, machineId(m), path);
      requireThat(conn === connections.get(m.id) && !bytes.includes(conn.token) && !bytes.includes(conn.gateway.token),
        "Couldn’t verify this project file.", 409);
      return bytes;
    },
    inspect: (m, data) => ["desktop", "browser"].includes(data.op)
      ? screen(boat, machineId(m), data) : inspect(boat, machineId(m), data),
    previewPort: (m, port) => ports.port(m, port),
    capture: m => api.rpc(connections.get(m.id), "managed_capture", { sessionId: m.session }),
    async restore(m, checkpoint, operation) {
      const session = await api.rpc(connections.get(m.id), "managed_install", { cwd: home + "/project", checkpoint, operation });
      requireThat(session === operation, "Couldn’t confirm the handoff.", 502);
      return session;
    },
    outcome: async (m, operation) => api.rpc(connections.get(m.id), "managed_outcome", { operation }),
    history: (m, before) => api.history(connections.get(m.id), m, before),
    checkSnapshots: async () => (await availableFleet(boat)).savedSnapshots,
    async removeSnapshot(name) {
      requireThat(typeof name === "string" && /^[a-z0-9][a-z0-9_-]*$/i.test(name), "Invalid snapshot name.");
      await boat("snapshot", "rm", name);
    },
    async renew(m, deadline) {
      await boat("extend", machineId(m), "--ttl", remaining(deadline));
      connections.get(m.id)?.gateway.renew(deadline);
    },
    async jobBootId(m) {
      const raw = await boat("exec", machineId(m), "--json", "--", "/bin/cat", "/proc/sys/kernel/random/boot_id");
      const id = JSON.parse(raw).stdout?.trim();
      requireThat(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id), "Couldn’t identify the machine boot.", 502);
      return id;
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
      const raw = await boat("exec", machineId(m), "--status", processId(pid), "--json");
      requireThat(JSON.parse(raw).running === false, "Boat hasn’t confirmed the job stopped.", 502);
    },
    changes: (m, baseSha) => captureChanges(boat, taskVM(m), baseSha),
    async testTask(m, command) {
      requireThat(typeof command === "string" && command.trim() && command.length <= 16384 && !command.includes("\0"), "Check the test command.");
      const result = await boat("exec", taskVM(m), "--timeout", "120", "--json", "--", "sh", "-ec",
        'cd "$HOME/project"; if bash -eo pipefail -c -- "$1" </dev/null >/dev/null 2>&1; then printf passed; else printf failed; fi',
        "carbon", command);
      return JSON.parse(result).stdout === "passed";
    },
    forget: disconnect,
    pulse: m => api.pulse(connections.get(m.id), m),
    taskSignals: (m, after) => api.taskSignals(connections.get(m.id), m, after),
    chat: (m, ...args) => api.chat(connections.get(m.id), m, ...args),
    control: (m, task, data) => api.control(connections.get(m.id), m, task, data),
    close() { ports.disconnect(); for (const id of connections.keys()) disconnect(id); },
  };
}
