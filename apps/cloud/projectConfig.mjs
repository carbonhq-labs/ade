import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { field, requireThat } from "./plans.mjs";
import { hash, now } from "./store.mjs";

export function variableName(value) {
  const name = field(value, "name");
  requireThat(/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !/^(?:CARBON_|LD_|DYLD_|GIT_|BASH_|ANTHROPIC_|OPENAI_|HOME$|PATH$|NODE_OPTIONS$|ENV$|__proto__$|PYTHONPATH$|PYTHONHOME$|SHELLOPTS$|BASHOPTS$)/i.test(name), "Use a non-reserved variable name.");
  return name;
}

export function validateVariables(variables) {
  requireThat(variables && typeof variables === "object" && !Array.isArray(variables), "Check the variables.");
  requireThat(Object.keys(variables).length <= 50, "Up to 50 variables.");
  for (const [name, value] of Object.entries(variables)) {
    requireThat(name === variableName(name) && typeof value === "string" && value.length > 0 && value.length <= 8192 && !value.includes("\0"), "Check the variable value.");
  }
  return variables;
}

export function projectConfig(store, secret) {
  const key = hkdfSync("sha256", secret, "", "carbon/project/v1", 32);
  async function get(project, member) {
    const row = await store.one("SELECT data FROM project_config WHERE project=? AND member=?", project, member);
    if (!row) return { variables: {}, servers: [], setup: "", startup: "", snapshots: false };
    const [nonce, tag, body] = JSON.parse(row.data).map(s => Buffer.from(s, "base64"));
    const cipher = createDecipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([project, member])));
    cipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([cipher.update(body), cipher.final()]).toString());
  }
  async function save(project, member, config, insertOnly = false) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([project, member])));
    const body = Buffer.concat([cipher.update(JSON.stringify(config)), cipher.final()]);
    const data = JSON.stringify([nonce, cipher.getAuthTag(), body].map(s => s.toString("base64")));
    const conflict = insertOnly ? "" : " ON CONFLICT(project,member) DO UPDATE SET data=excluded.data";
    await store.run("INSERT INTO project_config VALUES(?,?,?)" + conflict, project, member, data);
  }
  async function dispatch(w, uid, data) {
    const id = field(data.project, "project");
    return store.atomic(async () => {
      store.paid(await store.access(w.id, uid, false, true));
      const p = await store.one("SELECT * FROM projects WHERE workspace=? AND id=?", w.id, id);
      requireThat(p && await store.allowed(p, uid), "You don’t have access to this project.", 403);
      const mine = await get(id, uid);
      const shared = await get(id, "");
      if (data.edit === "setup") {
        for (const k of ["setup", "startup"]) {
          requireThat(typeof data[k] === "string" && data[k].length <= 16384 && !data[k].includes("\0"), "Check the script.");
          mine[k] = data[k];
        }
        mine.snapshots = data.snapshots === true;
        mine.version = randomUUID();
        delete mine.built;
        await save(id, uid, mine);
      } else if (data.edit === "variable") {
        const name = variableName(data.name);
        requireThat(!data.shared || p.creator === uid, "Only the project creator can change shared variables.", 403);
        const target = data.shared ? shared : mine;
        if (data.remove) delete target.variables[name];
        else {
          target.variables[name] = data.value;
          validateVariables(target.variables);
        }
        target.environment = randomUUID();
        await save(id, data.shared ? "" : uid, target);
        await store.run(`UPDATE machine_setup SET dirty=1 WHERE machine IN
          (SELECT id FROM machines WHERE project=? AND (creator=? OR ?=1))`, id, uid, Number(!!data.shared));
      } else if (data.edit === "mcp") {
        const name = field(data.name, "server name");
        requireThat(/^[a-zA-Z0-9_-]+$/.test(name), "Use a short server name without spaces.");
        mine.servers = mine.servers.filter(s => s.name !== name);
        if (!data.remove) {
          const url = URL.parse(field(data.url, "server URL", 1024));
          requireThat(url?.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash, "Use an HTTPS endpoint without credentials.");
          requireThat(mine.servers.length < 20, "Up to 20 servers.");
          mine.servers.push({ name, url: url.href });
        }
        mine.environment = randomUUID();
        await save(id, uid, mine);
        await store.run(`UPDATE machine_setup SET dirty=1 WHERE machine IN
          (SELECT id FROM machines WHERE project=? AND creator=?)`, id, uid);
      } else requireThat(!data.edit, "Unknown project setting.");
      return { ...mine, variables: Object.keys(mine.variables), shared: Object.keys(shared.variables) };
    });
  }
  async function files(w, uid, data) {
    const id = field(data.project, "project");
    return store.atomic(async () => {
      store.paid(await store.access(w.id, uid, false, true));
      const p = await store.one("SELECT * FROM projects WHERE workspace=? AND id=?", w.id, id);
      requireThat(p?.creator === uid && !p.repo, "Only the creator of a folder project can change its files.", 403);
      requireThat(data.confirm === true, "Confirm this change first.");
      if (data.remove === true) {
        await store.run("DELETE FROM project_copies WHERE project=?", id);
        await store.run("DELETE FROM project_config WHERE project=? AND member=':files'", id);
        return;
      }
      requireThat(Array.isArray(data.files) && data.files.length > 0 && data.files.length <= 2000, "Select up to 2,000 files.");
      const paths = new Set();
      let bytes = 0;
      const files = data.files.map(file => {
        const path = file?.path;
        requireThat(typeof path === "string" && path.length <= 512 && !/[\\:\x00-\x1f]/.test(path) &&
          path.split("/").every(part => part && !part.startsWith(".") && !/^(?:node_modules|credentials|id_rsa|id_ed25519)$/i.test(part)) &&
          !/\.(?:pem|key|p12|pfx|env)$/i.test(path) && !paths.has(path), "Check the selected paths.");
        paths.add(path);
        const content = file.content;
        requireThat(typeof content === "string" && Buffer.from(content, "base64").toString("base64") === content, "Invalid file content.");
        bytes += Buffer.byteLength(content, "base64");
        requireThat(bytes <= 12 * 1024 * 1024, "Choose up to 12 MB of files.");
        return { path, content };
      });
      await save(id, ":files", { files });
      await store.run("INSERT INTO project_copies VALUES(?,?,?) ON CONFLICT(project) DO UPDATE SET count=excluded.count,updated=excluded.updated", id, files.length, randomUUID());
    });
  }
  async function resolve(m, review = false) {
    const mine = review ? { variables: {}, servers: [] } : await get(m.project, m.creator);
    const shared = await get(m.project, "");
    const copy = await store.one("SELECT * FROM project_copies WHERE project=?", m.project);
    const files = copy ? (await get(m.project, ":files")).files : undefined;
    const snapshot = mine.snapshots && !copy ? "carbon-" + hash(JSON.stringify([m.project, m.creator, m.size, m.branch, m.harness])).slice(0, 24) : null;
    return { ...mine, files, variables: { ...shared.variables, ...mine.variables }, environment: [shared.environment, mine.environment].join(":"), snapshot,
      restore: snapshot && mine.built?.name === snapshot,
      builtSnapshot: () => store.atomic(async () => {
        await store.access(m.workspace, m.creator, false, true);
        const current = await get(m.project, m.creator);
        if (current.version === mine.version) await save(m.project, m.creator, { ...current, built: { name: snapshot, at: now(), size: m.size } });
      }) };
  }
  return { dispatch, resolve, files, get, save };
}
