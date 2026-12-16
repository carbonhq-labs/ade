import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { connections } from "./connections.mjs";
import { field, now, Refusal, requireThat } from "./plans.mjs";
import { projectConfig, validateVariables } from "./projectConfig.mjs";
import { verifyProvider } from "./proxy.mjs";
import { location } from "./recipes.mjs";
import { read } from "./service.mjs";
import { deployment } from "./splitDeployment.mjs";
import { hash, secret } from "./store.mjs";

async function eligible({ store, verify }, { workspace, member, session, expires }, lock = false) {
  const w = await store.access(workspace, member, true, lock);
  await verify(w, member);
  requireThat(expires > now() && await store.one(`SELECT id FROM session WHERE id=? AND "userId"=? AND "expiresAt">now()`,
    session, member), "Sign in again to finish setup.", 401);
}

export async function setupTicket(app, workspace, member, session) {
  const { store } = app;
  return store.atomic(async () => {
    const expires = now() + 120;
    await eligible(app, { workspace, member, session, expires }, true);
    await store.run("DELETE FROM split_setup_tickets WHERE expires<=?", now());
    const { count } = await store.one("SELECT count(*) AS count FROM split_setup_tickets WHERE workspace=?", workspace);
    requireThat(Number(count) < 10, "Wait a moment before trying setup again.", 429);
    const ticket = secret();
    await store.run("INSERT INTO split_setup_tickets(digest,workspace,member,session,expires) VALUES(?,?,?,?,?)",
      hash(ticket), workspace, member, session, expires);
    return { ticket };
  });
}

async function checkRepository(send, key, repo, branch) {
  async function get(path) {
    const res = await send(`https://api.github.com/repos/${repo}${path}`, {
      headers: { authorization: "Bearer " + key, "user-agent": "Carbon", accept: "application/vnd.github+json" },
      redirect: "error", signal: AbortSignal.timeout(10000),
    });
    requireThat(res.ok, "Check the repository, branch and GitHub read access.", 409);
    return res.json();
  }
  const info = await get("");
  requireThat(info?.full_name?.toLowerCase() === repo.toLowerCase() && !info.disabled, "Check the GitHub repository.", 409);
  const name = branch || info.default_branch;
  requireThat(name, "Choose a pushed branch.", 409);
  location(repo, name);
  const ref = await get("/branches/" + encodeURIComponent(name));
  requireThat(ref?.name === name && /^[a-f0-9]{40}$/.test(ref.commit?.sha), "Check the GitHub branch.", 409);
  return name;
}

export async function setupService(config, send = fetch) {
  requireThat(config.profile === "boat" && config.role === "setup", "Use the private setup login.", 503);
  const app = await deployment(config);
  const { store } = app;
  const models = await connections(store, config.encryptionSecret);
  const personal = projectConfig(store, config.encryptionSecret);
  async function provision(ticket, data) {
    const digest = hash(ticket);
    const grant = await store.one(`UPDATE split_setup_tickets SET used=true WHERE digest=? AND NOT used AND expires>?
      RETURNING workspace,member,session,expires`, digest, now());
    requireThat(grant, "Setup expired. Try again.", 403);
    await eligible(app, grant);
    const { member, workspace } = grant;
    requireThat(data && typeof data === "object" && !Array.isArray(data) &&
      Object.keys(data).every(k => ["repo","branch","github","anthropic","initialize","variables"].includes(k)), "Check setup details.");
    const repo = field(data.repo, "repository", 180);
    const { branch = "", initialize = "", variables = {} } = data;
    location(repo, branch);
    validateVariables(variables);
    requireThat(typeof initialize === "string" && initialize.length <= 16384 && !initialize.includes("\0"), "Check the setup command.");
    const versions = await models.versions(member);
    const keys = {};
    for (const provider of ["github","anthropic"]) {
      requireThat(!versions[provider] || data[provider] === undefined, "Refresh to use your existing connection.", 409);
      const key = versions[provider] ? await models.read(member, provider, versions[provider]) : data[provider];
      requireThat(typeof key === "string" && /^[!-~]{16,512}$/.test(key) &&
        (provider === "github" ? !key.startsWith("sk-ant-") : key.startsWith("sk-ant-api-")), `Check the ${provider} connection.`);
      keys[provider] = key;
    }
    const setup = [repo, branch, initialize, ...Object.keys(variables), ...Object.values(variables)];
    requireThat(!Object.values(keys).some(key => setup.some(value => value.includes(key))), "Keep provider credentials out of setup.");
    const selected = await checkRepository(send, keys.github, repo, branch);
    requireThat(!Object.values(keys).some(key => selected.includes(key)), "Keep provider credentials out of the branch name.");
    await verifyProvider("anthropic", keys.anthropic, send);
    return store.atomic(async () => {
      await eligible(app, grant, true);
      requireThat(await store.one("SELECT digest FROM split_setup_tickets WHERE digest=? AND used AND expires>? FOR UPDATE",
        digest, now()), "Setup expired. Try again.", 403);
      const projects = await store.all("SELECT repo FROM projects WHERE workspace=? AND creator=?", workspace, member);
      requireThat(projects.length < 100, "Project limit reached.", 409);
      requireThat(!projects.some(p => p.repo.toLowerCase() === repo.toLowerCase()), "This repository is already connected.", 409);
      const current = await models.versions(member);
      for (const provider of ["github","anthropic"]) {
        requireThat(current[provider] === versions[provider], "Your connections changed. Refresh and try again.", 409);
        if (!current[provider]) await models.save(member, provider, keys[provider], undefined, true);
      }
      const id = randomUUID();
      await store.run("INSERT INTO projects VALUES(?,?,?,?,'private')", id, workspace, member, repo);
      await store.run("INSERT INTO project_details VALUES(?,?,?,'small','',0,?)", id, repo, selected, now());
      await personal.save(id, member, { variables, servers: [], setup: initialize, startup: "", snapshots: false,
        version: randomUUID(), environment: randomUUID() }, true);
      return { id };
    });
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const origin = req.headers.origin;
      if (origin) {
        requireThat(["tauri://localhost","http://tauri.localhost","https://tauri.localhost",config.url].includes(origin),
          "Unknown origin.", 403);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
        res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
      }
      requireThat(req.url === "/provision", "Unknown route.", 404);
      if (req.method === "OPTIONS") return res.writeHead(204).end();
      requireThat(req.method === "POST" && /^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""), "Send JSON.");
      const match = /^Bearer ([\w-]{43})$/.exec(req.headers.authorization ?? "");
      requireThat(match, "Request a setup ticket.", 401);
      const result = await provision(match[1], JSON.parse((await read(req, 128 * 1024)).toString("utf8")));
      res.end(JSON.stringify(result));
    } catch (error) {
      const known = error instanceof Refusal;
      res.writeHead(known ? error.status : 503);
      res.end(JSON.stringify({ message: known ? error.message : "Couldn’t verify project setup. Try again." }));
    }
  });
  return { server, async close() {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await app.close();
  } };
}
