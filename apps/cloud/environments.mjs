import { now, hash } from "./store.mjs";
import { requireThat, field } from "./plans.mjs";
import { validateVariables, variableName } from "./projectConfig.mjs";

export const environmentSchema = `
  CREATE TABLE IF NOT EXISTS machine_setup(
    machine TEXT PRIMARY KEY REFERENCES machines ON DELETE CASCADE,
    logs TEXT NOT NULL, dirty INTEGER NOT NULL DEFAULT 0, expires INTEGER
  );`;

export function environments(store, personal, recipes, builds, driver) {
  const { one, run, atomic } = store;
  const member = m => ":task:" + m.id;
  const load = m => personal.get(m.project, member(m));
  const status = id => one("SELECT * FROM machine_setup WHERE machine=?", id);
  async function log(id, text) {
    const state = await status(id);
    if (!state) return;
    const messages = JSON.parse(state.logs);
    messages.push(String(text).slice(0, 240));
    await run("UPDATE machine_setup SET logs=? WHERE machine=?", JSON.stringify(messages.slice(-80)), id);
  }
  async function recipe(m, p, review, requested = []) {
    const shared = await recipes.current(p);
    const config = await personal.resolve(m, review);
    requireThat(Array.isArray(requested) && requested.length <= 8 &&
      requested.every(repo => shared.repositories.some(r => r.lazy && r.repo === repo)), "Select on-demand repositories from the project.");
    const repositories = shared.repositories.filter(r => !r.lazy || requested.includes(r.repo));
    const first = repositories[0];
    if (m.branch) first.branch = m.branch;
    if (config.setup?.trim()) first.scripts.initialize = [first.scripts.initialize, config.setup].filter(Boolean).join("\n");
    if (config.startup?.trim()) first.startup.push({ name: "Personal startup", command: config.startup, timeout: 300 });
    const version = shared.version;
    const fingerprint = hash(JSON.stringify([m.workspace, p.id, m.creator, m.size, m.harness, version,
      config.version, repositories.filter(r => !r.lazy), driver.imageRevision ?? "ubuntu-24.04-carbon-v1", "x86_64"]));
    return { ...config, repositories, version, fingerprint, snapshots: shared.snapshots || config.snapshots === true };
  }
  function prune(pin) {
    for (const [name, until] of Object.entries(pin.expiry)) {
      if (until <= now()) {
        delete pin.variables[name];
        delete pin.expiry[name];
      }
    }
    return Math.min(...Object.values(pin.expiry));
  }
  async function save(m, pin, dirty) {
    const expires = prune(pin);
    await personal.save(m.project, member(m), pin);
    await run(`INSERT INTO machine_setup(machine,logs,dirty,expires) VALUES(?,'[]',?,?)
      ON CONFLICT(machine) DO UPDATE SET dirty=excluded.dirty,expires=excluded.expires`,
      m.id, Number(dirty), Number.isFinite(expires) ? expires : null);
  }
  async function boot(m, p, fresh, data, review) {
    return atomic(async () => {
      await store.access(m.workspace, m.creator, false, true);
      const previous = await status(m.id);
      let pin, config;
      if (m.kind === "review") {
        requireThat(review && fresh && p.repo, "Review machines are disposable.", 409);
        pin = { version: data.expectedSetup ?? 0, review: true, servers: [], variables: {}, expiry: {},
          repositories: [{ repo: p.repo, branch: "", lazy: false, startup: [], commands: [] }] };
        config = { servers: [], variables: {} };
      } else if (!fresh && !previous) {
        pin = {
          version: 0, legacy: true, servers: [], variables: {}, expiry: {},
          repositories: [{ repo: p.repo, branch: "", lazy: false, startup: [], commands: [] }],
        };
        config = { servers: [], variables: {} };
      } else if (fresh) {
        if (data.expectedCopy !== undefined) {
          const copy = await one("SELECT updated FROM project_copies WHERE project=?", p.id);
          requireThat((copy?.updated ?? null) === data.expectedCopy, "The uploaded copy changed. Review it before starting.", 409);
        }
        config = await recipe(m, p, review, data.repositories);
        requireThat((data.expectedSetup ?? 0) === config.version, "Project setup changed. Review it before starting.", 409);
        pin = {
          repositories: config.repositories, version: config.version, review, environment: config.environment,
          servers: config.servers, variables: review ? {} : validateVariables(data.variables ?? {}), expiry: {},
        };
      } else {
        pin = await load(m);
        requireThat(pin.repositories, "This machine’s setup was revoked.", 403);
        config = pin.legacy ? { servers: [], variables: {} } : await personal.resolve(m, pin.review);
        delete config.files;
        config.reload = !!previous.dirty || (previous.expires != null && previous.expires <= now()) || pin.environment !== config.environment;
        config.previousServers = pin.servers;
        pin.environment = config.environment;
      }
      await save(m, pin, config.reload ? 2 : 0);
      config.variables = { ...config.variables, ...pin.variables };
      config.version = pin.version;
      config.repositories = pin.repositories;
      config.log = text => log(m.id, text);
      if (driver.setup) {
        const active = fresh && !review && config.snapshots && !config.files && m.audience === "private"
          ? await builds.active(m, config.fingerprint) : null;
        config.snapshot = active?.snapshot ?? null;
        config.restore = !!active;
        config.buildId = active?.id;
        if (active) config.heads = JSON.parse(active.heads);
      }
      return config;
    });
  }
  async function describe(m) {
    const row = await status(m.id);
    if (!row) return { version: 0, logs: [], commands: [], variables: [], repositories: [] };
    const pin = await load(m);
    requireThat(pin.repositories, "This machine’s setup was revoked.", 403);
    prune(pin);
    return { version: pin.version, logs: JSON.parse(row.logs), variables: Object.keys(pin.variables),
      repositories: pin.repositories.map(r => r.repo),
      commands: pin.repositories.flatMap(r => r.commands.map(({ name, timeout }) => ({ repo: r.repo, name, timeout }))) };
  }
  async function variable(m, data, stop) {
    const name = variableName(data.name);
    const pin = await load(m);
    requireThat(pin.repositories && !pin.review, "Task variables are unavailable on this machine.", 409);
    delete pin.expiry[name];
    if (data.remove === true) delete pin.variables[name];
    else {
      pin.variables[name] = data.value;
      validateVariables(pin.variables);
      if (data.ttl != null) {
        requireThat(Number.isInteger(data.ttl) && data.ttl >= 60 && data.ttl <= 86400, "Choose an expiry from one minute to one day.");
        pin.expiry[name] = now() + data.ttl;
      }
    }
    await atomic(async () => {
      await store.access(m.workspace, m.creator, false, true);
      await save(m, pin, true);
    });
    if (m.state === "running") await stop(m, false, "Task variables changed. Resume to use the new environment.");
    return describe(m);
  }
  async function named(m, data) {
    const pin = await load(m);
    const repo = pin.repositories?.find(r => r.repo === data.repo);
    const command = repo?.commands.find(c => c.name === field(data.name, "command"));
    requireThat(command && !pin.review, "Choose a command from this machine’s setup.", 409);
    const path = repo === pin.repositories[0] ? "project" : "repos/" + repo.repo;
    const script = Buffer.from(command.command).toString("base64");
    return {
      command: `${repo.repo || "Project"}: ${command.name}`, timeout: command.timeout, requestId: data.requestId,
      execute: `python3 -c 'import base64,json,os,pathlib,sys
env=pathlib.Path("/tmp/.carbon-env")
os.environ.update(json.loads(env.read_text()))
os.chdir(pathlib.Path.home()/sys.argv[1])
os.execl("/bin/bash","bash","-eo","pipefail","-c",base64.b64decode(sys.argv[2]).decode())' '${path}' '${script}'`,
    };
  }
  async function invalid(id) {
    return !!await one("SELECT 1 FROM machine_setup WHERE machine=? AND (dirty=1 OR expires<=?)", id, now());
  }
  async function ready(m) {
    const result = await run(`UPDATE machine_setup SET dirty=0 WHERE machine=? AND dirty!=1 AND (expires IS NULL OR expires>?)`, m.id, now());
    requireThat(result.changes, "Environment changed during startup. Resume with the new values.", 409);
    if (m.config.previousServers) {
      const pin = await load(m);
      pin.servers = m.config.servers;
      await personal.save(m.project, member(m), pin);
    }
  }
  async function remove(m) {
    await run("DELETE FROM machine_setup WHERE machine=?", m.id);
    await run("DELETE FROM project_config WHERE project=? AND member=?", m.project, member(m));
  }
  async function captureArtifact(m, path) {
    const values = [];
    for (const memberId of ["", m.creator, member(m)]) {
      const config = await personal.get(m.project, memberId);
      values.push(...Object.values(config.variables));
    }
    const unsafe = "Remove environment values before saving this file.";
    requireThat(!values.some(value => path.includes(value)), unsafe);
    const bytes = await driver.captureArtifact(m, path);
    requireThat(!await invalid(m.id), "Environment changed. Resume the machine.", 409);
    requireThat(!values.some(value => bytes.includes(value)), unsafe);
    return bytes;
  }
  return { boot, describe, variable, named, recipe, invalid, remove, ready, captureArtifact };
}
