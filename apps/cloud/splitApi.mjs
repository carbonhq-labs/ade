import { createServer } from "node:http";
import { betterAuth } from "better-auth";
import { bearer } from "better-auth/plugins";
import { toNodeHandler } from "better-auth/node";
import { agents } from "./connections.mjs";
import { machines } from "./machines.mjs";
import { plans, sizes, field, Refusal, requireThat } from "./plans.mjs";
import { recordActivity } from "./settings.mjs";
import { read } from "./service.mjs";
import { deployment, signInConfig } from "./splitDeployment.mjs";
import { taskApi } from "./taskApi.mjs";
import { onboarding } from "./splitOnboarding.mjs";

export async function hostedApi(config) {
  requireThat(config.role === "api" && !config.driver && !config.workerSecret && !config.encryptionSecret,
    "Do not give the API worker credentials.", 503);
  const app = await deployment(config);
  const { store, billing, verified, verify } = app;
  const auth = betterAuth({ ...signInConfig(store, config), plugins: [bearer({ requireSignature: true })] });
  const handleAuth = toNodeHandler(auth);
  const enroll = onboarding(store, config, auth);
  const stopRefresh = config.polar.api && config.polar.secret ? billing.startRefresh() : null;
  const models = {
    async versions(member) {
      const rows = await store.all("SELECT provider,nonce FROM provider_connections WHERE owner=?", member);
      return Object.fromEntries(rows.map(row => [row.provider, Buffer.from(row.nonce).toString("hex")]));
    },
  };
  const { access } = machines(store, { disabled: true }, models, {}, { authSecret: config.identitySecret });
  const catalog = { apiAccess: true, compute: false, local: true, agents: { claude_code: agents.claude_code }, plans, sizes };
  const api = taskApi(store, { access }, models, catalog, config.identitySecret, app);

  async function handle(req, res) {
    const json = (data, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data ?? {}));
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const path = req.url;
      requireThat(!req.headers.origin || req.headers.origin === config.url, "Unknown origin.", 403);
      if (path === "/health" && req.method === "GET") {
        const { workerOnline } = await app.stats();
        return json({ workerOnline }, workerOnline ? 200 : 503);
      }
      if (path.startsWith("/api/v1/")) return await api.handle(req, res, path, read, json);
      requireThat(req.method === "POST", "Unknown route.", 404);
      if (path === "/polar") {
        await billing.webhook((await read(req)).toString("utf8"), req.headers);
        return json({});
      }
      if (path === "/api/auth/sign-in/email" || path === "/api/auth/sign-out") return await handleAuth(req, res);
      const data = async () => {
        requireThat(/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""), "Send JSON.", 415);
        return JSON.parse((await read(req, 16384)).toString("utf8"));
      };
      if (path === "/onboarding/start" || path === "/onboarding/finish") {
        return json(await enroll(path.slice("/onboarding/".length), await data()));
      }
      const action = path.slice(1);
      requireThat(["overview","apiKeyCreate","apiKeyList","apiKeyRevoke","onboarding/workspace"].includes(action), "Unknown route.", 404);
      const session = await auth.api.getSession({ headers: new Headers({ authorization: req.headers.authorization ?? "" }) });
      requireThat(session?.user, "Sign in again.", 401);
      const { id, name, email } = session.user;
      await verified(id);
      if (action === "onboarding/workspace") return json(await enroll("workspace", await data(), id));
      if (action === "overview") {
        const workspaces = await store.overview(id);
        for (const w of workspaces) {
          if (w.plan) await verify(await store.access(w.id, id), id);
        }
        const versions = await models.versions(id);
        return json({ ...catalog, user: { id, name, email }, workspaces, versions, connections: Object.keys(versions), providers: [] });
      }
      const body = await data();
      const workspace = field(body?.workspace, "workspace");
      const result = await api.manage(action, workspace, id, body);
      await recordActivity(store, action, id, { workspace });
      json(result);
    } catch (error) {
      if (res.headersSent) return res.end();
      if (error instanceof Refusal) return json({ message: error.message }, error.status);
      if (error instanceof SyntaxError) return json({ message: "Invalid JSON." }, 400);
      json({ message: "Cloud request failed." }, 503);
    }
  }
  const server = createServer(handle);
  async function close() {
    await api.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await stopRefresh?.();
    await store.close();
  }
  return { server, close };
}
