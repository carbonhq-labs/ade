import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { Refusal, requireThat } from "./plans.mjs";
import { proxy } from "./proxy.mjs";
import { copyFiles, inspectSnapshot, resetBoot, runStep } from "./boatSetupGuest.mjs";
import { reviewCheckout } from "./reviewCheckout.mjs";

const pathFor = (repo, i) => i ? "repos/" + repo.repo : "project";
const gitScript = String.raw`
  export GIT_TERMINAL_PROMPT=0 GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
  url=http://127.0.0.1:7412/repo.git
  branch=$2
  path="$HOME/$4"
  if test -n "$5"; then
    key=$(cat "$5")
    rm "$5"
    for n in $(seq 1 40); do
      if printf 'Authorization: Bearer %s\n' "$key" | curl -qfsS --max-time 1 -H @- http://127.0.0.1:7412/health >/dev/null; then break; fi
      test "$n" -lt 40
      sleep 0.25
    done
  else
    key=$6
  fi
  auth() {
    HEADER="Authorization: Bearer $key" git --config-env=http.extraHeader=HEADER -c core.hooksPath=/dev/null "$@"
  }
  if test -n "$branch"; then git check-ref-format "refs/heads/$branch"; fi
  if test "$3" = restore; then
    cd "$path"
    changes=$(git status --porcelain --untracked-files=normal)
    test -z "$changes"
    old=$(git rev-parse HEAD)
    if test -z "$branch"; then
      branch=$(auth ls-remote --symref "$url" HEAD |
        awk '$1=="ref:" && $3=="HEAD" {sub("^refs/heads/", "", $2); print $2}')
    fi
    git check-ref-format "refs/heads/$branch"
    auth fetch -q --no-tags "$url" "+refs/heads/$branch:refs/remotes/origin/$branch"
    git -c core.hooksPath=/dev/null checkout -q --no-overwrite-ignore -B "$branch" "refs/remotes/origin/$branch"
  else
    auth clone -q -- "$url" "$path"
    cd "$path"
    if test -n "$branch"; then git -c core.hooksPath=/dev/null checkout -q -B "$branch" "refs/remotes/origin/$branch"; fi
  fi
  git remote set-url origin "https://github.com/$1.git"
  git symbolic-ref HEAD
  git rev-parse --verify HEAD^{commit}
  if test "$3" = restore && test "$old" != "$(git rev-parse HEAD)"; then
    if git diff --quiet "$old" HEAD -- ':(glob)**/*.lock' ':(glob)**/*lock*.json' ':(glob)**/*lock*.yaml' \
        ':(glob)**/*lock*.yml' ':(glob)**/go.sum' ':(glob)**/bun.lockb' ':(glob)**/requirements*.txt' \
        ':(glob)**/npm-shrinkwrap.json' ':(glob)**/*.lockfile' ':(glob)**/*.lock.hcl' \
        ':(glob)**/go.work.sum' ':(glob)**/gems.locked'; then echo moved; else echo dependencies; fi
  fi`;

export async function checkout(boat, vm, m, repo, gateway, path = "project") {
  let raw;
  try {
    raw = await boat("exec", vm, "--timeout", "120", "--json", "--", "sh", "-ec", gitScript,
      "carbon", repo, m.branch ?? "", m.config?.restore ? "restore" : "fresh", path, gateway.file ?? "", gateway.token ?? "");
  } finally { gateway.finishClone(); }
  if (!m.onCheckout && !gateway.file) return;
  const match = /^refs\/heads\/([^\s\x00-\x1f]{1,240})\n([a-f0-9]{40})(?:\n(moved|dependencies))?\n?$/.exec(JSON.parse(raw).stdout);
  requireThat(match && (!m.branch || match[1] === m.branch), "Couldn’t identify the task’s pushed branch.", 502);
  const info = { base: match[1], baseSha: match[2] };
  await m.onCheckout?.(info);
  return { info, moved: match[3] };
}

export function boatSetup(boat, vm, m, { upload, openTunnel, forward, github, checkpoint, deadline }) {
  const config = m.config;
  const repos = config.repositories;
  const baking = config.build === "bake";
  const verifying = config.build === "verify";
  const exec = (...args) => boat("exec", vm, "--timeout", "120", "--", ...args);
  const python = (...args) => exec("python3", "-I", "-c", ...args);
  let interrupted;

  async function phase(label, fn) {
    await checkpoint();
    const start = Date.now();
    await config.log?.(`${label}: started`);
    let tick;
    const timer = setInterval(() => {
      if (!tick && !interrupted) tick = checkpoint().catch(error => { interrupted = error; }).finally(() => { tick = null; });
    }, 30_000);
    try {
      const result = await fn();
      await tick;
      if (interrupted) throw interrupted;
      await config.log?.(`${label}: passed (${Date.now() - start} ms)`);
      return result;
    } catch {
      await config.log?.(`${label}: failed (${Date.now() - start} ms)`);
      throw interrupted ?? new Refusal(502, `Cloud setup failed: ${label}. Check the configuration and timeout.`);
    } finally {
      clearInterval(timer);
      await tick;
    }
  }
  async function put(content) {
    const dir = "/tmp/carbon-" + randomUUID();
    await exec("mkdir", "-m", "700", dir);
    try {
      await upload("data", content, dir + "/data");
      await exec("sh", "-ec", 'chmod 600 "$1/data"; mv -T "$1/data" "$1.file"', "carbon", dir);
      return dir + ".file";
    } finally { await exec("rmdir", dir); }
  }
  async function clone(recipe, i) {
    const gateway = await proxy(null, deadline(), forward, null, { repo: recipe.repo, credential: github });
    let tunnel;
    try {
      tunnel = await openTunnel(vm, 7412, gateway.port, true);
      const file = await put(gateway.token);
      if (m.kind === "review") {
        return await reviewCheckout(boat, vm, m.reviewSource, { file, finishClone: gateway.finishClone });
      }
      const branch = (!i && !config.build && m.branch) || recipe.branch;
      const restore = config.restore && !recipe.lazy;
      const result = await checkout(boat, vm, { branch, config: { restore } }, recipe.repo,
        { file, finishClone: gateway.finishClone }, pathFor(recipe, i));
      requireThat(!baking || result.info.baseSha === config.heads?.[recipe.repo], "Snapshot source changed.", 409);
      return result;
    } finally {
      gateway.close();
      if (tunnel?.kill() && tunnel.exitCode === null && tunnel.once) {
        await once(tunnel, "exit", { signal: AbortSignal.timeout(5000) });
      }
    }
  }
  async function step(i, command, timeout, startup = false, port = 0) {
    requireThat(Number.isInteger(timeout) && timeout > 0 && timeout <= 3600, "Check the setup timeout.");
    const file = await put(command);
    const end = Date.now() + (timeout + 10) * 1000;
    const raw = await boat("exec", vm, "--detach", "--json", "--", "python3", "-I", "-c", runStep,
      file, pathFor(repos[i], i), String(timeout), String(port), startup && !config.build ? m.id : "");
    const pid = String(JSON.parse(raw).processId);
    requireThat(/^[1-9]\d*$/.test(pid) && Number.isSafeInteger(Number(pid)), "Invalid Boat process.", 502);
    try {
      let delay = 300;
      while (!interrupted && Date.now() < end) {
        const state = JSON.parse(await boat("exec", vm, "--status", pid, "--json"));
        requireThat(state.running === true || (state.running === false && state.exitCode === 0), "Setup command failed.");
        if (port) {
          const result = await boat("exec", vm, "--json", "--", "sh", "-ec",
            'if test -f "$1"; then rm "$1"; printf ready; fi', "carbon", file + ".ready");
          if (JSON.parse(result).stdout === "ready") return;
          requireThat(state.running, "Service not ready.");
        } else if (!state.running) return;
        await wait(delay);
        delay = Math.min(2000, delay * 2);
      }
      throw new Refusal(502, "Setup command timed out.");
    } catch (error) {
      await boat("exec", vm, "--kill", pid, "--json").catch(() => {});
      throw error;
    }
  }
  function inspect() {
    const repositories = repos.filter(r => !r.lazy).map((r, i) => {
      const head = config.heads?.[r.repo] ?? null;
      requireThat(!r.repo || !config.build || /^[a-f0-9]{40}$/.test(head), "Missing snapshot source.");
      return { name: r.repo, branch: r.branch, head, path: pathFor(r, i) };
    });
    const manifest = { project: m.project, creator: m.creator, size: m.size, harness: m.harness,
      snapshot: config.snapshot, version: config.version, repositories };
    return python(inspectSnapshot, baking ? "bake" : "verify", JSON.stringify(manifest));
  }
  async function prepare(repo) {
    requireThat(repos.length && (repo ?? "") === repos[0].repo && !repos[0].lazy, "Project setup mismatch.");
    requireThat(!config.build || !repos.some(r => r.lazy), "Lazy repositories cannot be baked.");
    requireThat(!config.build || (baking && !config.restore || verifying && config.restore), "Invalid snapshot phase.");
    requireThat(!(config.restore || config.build) || (config.snapshot && !config.files), "Unsafe snapshot.");
    await phase("Machine architecture", () => exec("sh", "-ec", 'test "$(uname -m)" = x86_64'));
    if (m.kind === "review") {
      requireThat(repo && m.reviewSource.repo === repo && !config.build && !config.restore, "Invalid review source.");
      const checkout = await phase("Checkout pull request", () => clone(repos[0], 0));
      m.prompt = await m.reviewPrompt(checkout);
      await exec("sh", "-ec", 'rm -rf -- "$HOME/review-source"; mkdir -p "$HOME/project"');
      return { scripts: [] };
    }
    if (config.restore) await phase("Snapshot inspection", inspect);
    if (verifying) return;
    const checkouts = [];
    for (const [i, r] of repos.entries()) {
      if (r.repo) checkouts[i] = await phase(`Checkout ${r.repo}`, () => clone(r, i));
      else if (!config.restore) await phase("Project folder", async () => {
        await exec("sh", "-ec", 'mkdir -p "$HOME/project"');
        if (config.files) await python(copyFiles, await put(JSON.stringify(config.files)));
      });
    }
    const scripts = [];
    for (const [i, r] of repos.entries()) {
      let action = "initialize";
      if (config.restore && !r.lazy) {
        if (!checkouts[i]?.moved) continue;
        if (r.scripts.refresh) action = "refresh";
        else if (checkouts[i].moved !== "dependencies") continue;
        else requireThat(r.scripts.initialize, "Dependencies changed. Fresh setup required.", 409);
      }
      if (r.scripts[action]) scripts.push({ i, r, action });
    }
    return { info: checkouts[0]?.info, scripts };
  }
  async function initialize(scripts) {
    for (const { i, r, action } of scripts) {
      await phase(`${action} ${r.repo || "project"}`, () => step(i, r.scripts[action], r.timeouts[action]));
    }
    if (baking) {
      await phase("Snapshot scrub", inspect);
      await phase("Snapshot bake", () => boat("snapshot", vm, config.snapshot));
    }
  }
  async function startup(restartPorts) {
    if (!config.build && !restartPorts) await phase("Environment", async () => {
      const file = await put(JSON.stringify(config.variables ?? {}));
      await exec("mv", "-fT", file, "/tmp/.carbon-env");
    });
    for (const [i, r] of repos.entries()) {
      for (const [n, entry] of r.startup.entries()) {
        if (restartPorts && !restartPorts.includes(entry.port)) continue;
        await phase(`Startup ${r.repo || "project"} #${n + 1}`, () => step(i, entry.command, entry.timeout, true, entry.port));
      }
    }
    await checkpoint();
  }
  const reset = () => phase("Stop previous services", () => python(resetBoot, m.id, "7317",
    ...repos.flatMap(r => r.startup.filter(s => s.port).map(s => String(s.port)))));
  return { prepare, initialize, reset, startup, phase };
}
