import { connections, agents, providers } from "./connections.mjs";
import { desktopLogin } from "./oauth.mjs";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { toNodeHandler } from "better-auth/node";
import { bearer } from "better-auth/plugins";
import { open, secret, hash, now } from "./store.mjs";
import { field, plans, sizes, Refusal, requireThat } from "./plans.mjs";
import { billing } from "./billing.mjs";
import { machines } from "./machines.mjs";

async function read(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    requireThat(size < 512 * 1024, "Request too large.", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function service({ url, origins, file, authSecret, polar, driver, social = {} }) {
  const store = open(file);
  const config = {
    database: store.db, baseURL: url, trustedOrigins: origins, secret: authSecret,
    emailAndPassword: { enabled: true }, plugins: [bearer({ requireSignature: true })],
    socialProviders: social, account: { accountLinking: { enabled: false } }, telemetry: { enabled: false },
  };
  await (await getMigrations(config)).runMigrations();
  const auth = betterAuth(config);
  const login = desktopLogin(auth, social, url);
  const handleAuth = toNodeHandler(auth);
  const billingApi = billing(store, polar, url);
  const models = connections(store, authSecret);
  const fleet = machines(store, driver, models);
  const catalog = { agents: driver.simulated ? { claude_code: agents.claude_code } : agents, plans, sizes: driver.sizes ?? sizes, providers: Object.keys(social), local: !!driver.simulated, demo: !!polar.demo };
  async function dispatch(action, user, data) {
    const uid = user.id;
    if (action === "overview") {
      const versions = models.versions(uid);
      return {
        ...catalog, user: { id: uid, name: user.name }, connections: Object.keys(versions), versions,
        workspaces: store.overview(uid, driver.requiresModel ? (owner, provider) => !models.read(owner, provider) : undefined),
      };
    }
    if (action === "connect" || action === "disconnect") {
      requireThat(driver.requiresModel, "This service has no connections.");
      requireThat(providers.includes(data.provider), "Unknown provider.");
      if (action === "connect") {
        const key = driver.simulated ? "sk-ant-api-demo-fixture" : field(data.key, "API key", 512);
        return { version: await models.save(uid, data.provider, key, driver.verify) };
      }
      models.remove(uid, data.provider);
      await fleet.sweep();
      return;
    }
    if (action === "workspace") return store.create(field(data.name, "workspace name"), uid);
    if (action === "join") return store.join(field(data.code, "invitation"), uid);
    const id = field(data.workspace, "workspace");
    const w = store.access(id, uid, ["checkout", "portal", "sync", "invite", "remove"].includes(action));
    if (action === "checkout") return billingApi.checkout(id, data.plan);
    if (action === "sync") {
      await billingApi.sync(id);
      await fleet.sweep();
      return;
    }
    if (action === "portal") return billingApi.portal(w);
    store.paid(w);
    if (action === "invite") {
      const code = secret();
      store.run("DELETE FROM invites WHERE expires<=?", now());
      store.run("INSERT INTO invites VALUES(?,?,?)", hash(code), id, now() + 86400);
      return { code };
    }
    if (action === "remove") {
      const member = field(data.member, "member");
      requireThat(member !== uid, "The owner must remain a member.");
      store.removeMember(id, member);
      await fleet.sweep();
      return;
    }
    if (action === "project") {
      const repo = field(data.repo, "GitHub repository", 180);
      requireThat(/^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i.test(repo), "Use a GitHub repository such as owner/repo.");
      const project = randomUUID();
      store.run("INSERT INTO projects VALUES(?,?,?,?,'private')", project, id, uid, repo);
      return { id: project };
    }
    if (action === "share") {
      store.share(w, uid, field(data.id, "resource"), data.audience, data.users);
      await fleet.sweep();
      return;
    }
    return fleet.act(w, user, action, data);
  }
  async function deliver(body, headers) {
    await billingApi.webhook(body, headers);
    await fleet.sweep();
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const json = (body, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body ?? {}));
    };
    try {
      const origin = req.headers.origin;
      if (origin) {
        requireThat(origins.includes(origin) || origin === url, "Unknown origin.", 403);
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
        res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
        res.setHeader("Access-Control-Expose-Headers", "set-auth-token");
        res.setHeader("Vary", "Origin");
      }
      if (req.method === "OPTIONS") return res.writeHead(204).end();
      const path = new URL(req.url, url).pathname;
      if (path.startsWith("/login/")) return await login(req, res, path);
      if (path.startsWith("/api/auth/")) return await handleAuth(req, res);
      if (path === "/return") return res.end("Return to Carbon to see your plan.");
      if (path === "/plans") return json(catalog);
      if (polar.demo && path.startsWith("/fixture/")) return await polar.demo(req, res, deliver);
      requireThat(req.method === "POST", "Use POST.", 405);
      const body = await read(req);
      if (path === "/polar") {
        await deliver(body, req.headers);
        return json({});
      }
      requireThat(req.headers["content-type"]?.startsWith("application/json"), "Send JSON.", 415);
      const session = await auth.api.getSession({ headers: new Headers({ authorization: req.headers.authorization ?? "" }) });
      requireThat(session?.user, "Sign in again.", 401);
      const data = JSON.parse(body);
      requireThat(data && typeof data === "object", "Expected an object.");
      json(await dispatch(path.slice(1), session.user, data));
    } catch (error) {
      if (error instanceof Refusal) return json({ message: error.message }, error.status);
      if (error instanceof SyntaxError) return json({ message: "Invalid request." }, 400);
      console.error("Cloud request failed", error.name, error.code ?? error.statusCode ?? "");
      json({ message: "Cloud couldn’t complete the request. Try again." }, 502);
    }
  });
  await fleet.sweep();
  let cleanup;
  const timer = setInterval(() => {
    cleanup ??= fleet.sweep().catch(() => console.error("Cleanup failed")).finally(() => { cleanup = null; });
  }, 5000);
  timer.unref();
  let closing;
  async function shutdown() {
    clearInterval(timer);
    await new Promise(resolve => server.close(resolve));
    await cleanup;
    await fleet.sweep(true);
    await driver.close?.();
    store.close();
  }
  return { server, store, fleet, close: () => closing ??= shutdown() };
}

export async function listen(app, port) {
  app.server.listen(port, "127.0.0.1", () => console.log(`Carbon Cloud listening on 127.0.0.1:${port}`));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void app.close());
}
