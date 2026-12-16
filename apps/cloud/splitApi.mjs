import { createServer } from "node:http";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { bearer } from "better-auth/plugins";
import { toNodeHandler } from "better-auth/node";
import { agents } from "./connections.mjs";
import { machines } from "./machines.mjs";
import { now, plans, sizes, field, Refusal, requireThat } from "./plans.mjs";
import { recordActivity } from "./settings.mjs";
import { read } from "./service.mjs";
import { deployment, signInConfig } from "./splitDeployment.mjs";
import { taskApi } from "./taskApi.mjs";
import { betaInvites, onboarding } from "./splitOnboarding.mjs";
import { setupTicket } from "./splitSetup.mjs";
import { workflowApi } from "./splitWorkflows.mjs";

const signInPaths = new Set(["/plans", "/onboarding/start", "/onboarding/finish", "/onboarding/workspace",
  "/api/auth/sign-in/email", "/api/auth/sign-out", "/overview"]);

export async function hostedApi(config) {
  const hosted = config.profile === "boat";
  const invites = betaInvites(config);
  const limitedBeta = !!invites && config.betaMode !== "full";
  const loginOnly = !!config.signInEmails || limitedBeta;
  requireThat(config.role === "api" && !config.driver && !config.workerSecret && !config.encryptionSecret,
    "Do not give the API worker credentials.", 503);
  const origins = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", config.url];
  if (config.desktopOrigin) {
    requireThat(!hosted && /^http:\/\/(127\.0\.0\.1|localhost):[0-9]{1,5}$/.test(config.desktopOrigin) &&
      new URL(config.desktopOrigin).origin === config.desktopOrigin, "Use a loopback desktop origin.", 503);
    origins.push(config.desktopOrigin);
  }
  const app = await deployment(config);
  const { store, billing, verified } = app;
  const authOptions = signInConfig(store, config);
  if (invites) {
    async function invited(member) {
      const user = await store.one(`SELECT email FROM "user" WHERE id=?`, member);
      return invites.includes(user?.email?.toLowerCase());
    }
    authOptions.databaseHooks = { session: { create: { async before(session) {
      if (!await invited(session.userId)) {
        throw new APIError("UNAUTHORIZED", { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" });
      }
    } } } };
    const verify = app.verify;
    app.verify = async (workspace, member) => {
      requireThat(await invited(member), "Account unavailable.", 403);
      return verify(workspace, member);
    };
  }
  const auth = betterAuth({ ...authOptions, trustedOrigins: origins, plugins: [bearer({ requireSignature: true })] });
  const handleAuth = toNodeHandler(auth);
  const enroll = onboarding(store, config, auth, invites);
  const stopRefresh = config.polar.api && config.polar.secret ? billing.startRefresh() : null;
  const models = {
    async versions(member) {
      const rows = await store.all("SELECT provider,nonce FROM provider_connections WHERE owner=?", member);
      return Object.fromEntries(rows.map(row => [row.provider, Buffer.from(row.nonce).toString("hex")]));
    },
  };
  const { access } = machines(store, { disabled: true }, models, {}, { authSecret: config.identitySecret });
  const enrollment = { enrollment: !!config.mail, checkout: !loginOnly && !!app.checkout };
  const catalog = { apiAccess: !loginOnly, compute: false, local: !hosted, demo: false, providers: [],
    ...hosted ? { hosted: { ...enrollment, setup: !loginOnly } } : { sandbox: enrollment },
    ...limitedBeta ? { agents: {}, plans: [], sizes: [] } : { agents: { claude_code: agents.claude_code }, plans, sizes } };
  async function availableSizes() {
    if (limitedBeta) return [];
    if (!hosted) return sizes;
    const worker = await store.one("SELECT available_sizes FROM split_runtime WHERE id=1 AND expires>?", now());
    return sizes.map(s => ({ ...s, available: s.available !== false && !!worker?.available_sizes?.includes(s.id) }));
  }
  const api = taskApi(store, { access }, models, { ...catalog, availableSizes }, config.identitySecret, app);
  const workflows = !loginOnly && app.workflowSecret && await workflowApi(app, models, catalog, config.url);
  if (workflows) Object.assign(catalog, { workflows: true, automationEvents: config.automationEvents !== false, checkoutReviews: true });
  async function capabilities() {
    if (loginOnly || !app.team) return catalog;
    const active = await store.one("SELECT publishing FROM split_runtime WHERE id=1 AND expires>? AND available_sizes IS NOT NULL", now());
    return { ...catalog, delivery: true, publishing: !!active?.publishing, portPreviews: !!active };
  }

  async function handle(req, res) {
    const json = (data, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data ?? {}));
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const path = req.url;
      requireThat(!loginOnly || signInPaths.has(path), "Unknown route.", 404);
      const origin = req.headers.origin;
      if (origin) {
        requireThat(origins.includes(origin), "Unknown origin.", 403);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Last-Event-ID");
        res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
        res.setHeader("Access-Control-Expose-Headers", "set-auth-token");
      }
      if (req.method === "OPTIONS") return res.writeHead(204).end();
      if (req.method === "GET" && path === "/plans") return json({ ...await capabilities(), sizes: await availableSizes() });
      if (req.method === "GET" && (path === "/return" || path.startsWith("/return?"))) {
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        return res.end(`Return to Carbon to check your ${hosted ? "" : "sandbox "}subscription. Payment must be verified before a plan activates.`);
      }
      if (path === "/health" && req.method === "GET") {
        const { workerOnline } = await app.stats();
        return json({ workerOnline }, workerOnline ? 200 : 503);
      }
      if (path.startsWith("/api/v1/")) return await api.handle(req, res, path, read, json);
      requireThat(req.method === "POST", "Unknown route.", 404);
      const event = catalog.automationEvents && /^\/automation-events\/([a-f0-9-]{36})$/.exec(path);
      if (event) {
        const result = await workflows.receive(event[1], req.headers, await read(req, 256 * 1024 + 1));
        return json(result, result.challenge === undefined ? 202 : 200);
      }
      if (path === "/polar") {
        await billing.webhook((await read(req)).toString("utf8"), req.headers);
        return json({});
      }
      if (path === "/api/auth/sign-in/email" || (!hosted && path === "/api/auth/sign-out")) return await handleAuth(req, res);
      if (path === "/api/auth/sign-out") {
        const login = await auth.api.getSession({ headers: new Headers({ authorization: req.headers.authorization ?? "" }) });
        requireThat(login?.session, "Sign in again.", 401);
        await store.atomic(async () => {
          const result = await store.run(`DELETE FROM session WHERE id=? AND "userId"=?`, login.session.id, login.user.id);
          requireThat(result.changes === 1, "Could not confirm sign-out.", 503);
          await store.run("DELETE FROM split_checkout_tickets WHERE member=? AND digest IS NOT NULL", login.user.id);
        });
        return json({ success: true });
      }
      const data = async (limit = 16384) => {
        requireThat(/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""), "Send JSON.", 415);
        return JSON.parse((await read(req, limit)).toString("utf8"));
      };
      if (path === "/onboarding/start" || path === "/onboarding/finish") {
        return json(await enroll(path.slice("/onboarding/".length), await data()));
      }
      const action = path.slice(1);
      const task = app.chats && /^desktop\/(create|reply|receipt|read)$/.exec(action);
      const workflow = workflows && /^workflows\/(submit|receipt)$/.exec(action);
      const handoff = app.checkout && ["checkout","portal"].includes(action);
      requireThat(task || workflow || handoff || (hosted && action === "onboarding/setup") || (app.team && action === "team/revoke") ||
        ["overview","apiKeyCreate","apiKeyList","apiKeyRevoke","onboarding/workspace"].includes(action), "Unknown route.", 404);
      const session = await auth.api.getSession({ headers: new Headers({ authorization: req.headers.authorization ?? "" }) });
      requireThat(session?.user, "Sign in again.", 401);
      const { id, name, email } = session.user;
      requireThat(!invites || invites.includes(email?.toLowerCase()), "Sign in again.", 401);
      await verified(id);
      if (action === "onboarding/workspace") return json(await enroll("workspace", await data(), id));
      if (action === "overview") {
        if (limitedBeta) {
          const owned = await store.all("SELECT id,name FROM workspaces WHERE owner=? ORDER BY rowid", id);
          const workspaces = owned.map(w => ({ ...w, owner: true, admin: true, billing: false, plan: null, expires: null,
            used: 0, reserved: 0, invites: [], members: [], sources: [], projects: [], machines: [] }));
          return json({ ...catalog, privateTasks: false, user: { id, name, email }, workspaces, versions: {}, connections: [] });
        }
        const workspaces = await store.overview(id);
        for (const [index, w] of workspaces.entries()) {
          if (!w.plan) continue;
          const current = await store.access(w.id, id);
          try {
            const { verifiedUntil } = await billing.verifiedAccess(current);
            requireThat(current.plan === w.plan && current.expires === w.expires, "Check your subscription again.", 402);
            w.verifiedUntil = verifiedUntil;
          } catch (error) {
            if (!app.chats || error.status !== 402) throw error;
            workspaces[index] = { id: w.id, name: w.name, owner: w.owner, billing: w.billing, portalAvailable: w.portalAvailable, plan: null,
              expires: null, used: 0, reserved: 0, invites: [], members: [], sources: [], projects: [], machines: [] };
          }
        }
        if (app.team) await app.team.overview(workspaces, id);
        const versions = await models.versions(id);
        return json({ ...await capabilities(), sizes: await availableSizes(), privateTasks: !loginOnly && !!app.chats,
          user: { id, name, email }, workspaces, versions, connections: Object.keys(versions), providers: [] });
      }
      const body = await data(task || workflow ? 100 * 1024 : undefined);
      const workspace = field(body?.workspace, "workspace");
      if (app.team && action === "team/revoke") return json(await app.team.revoke(workspace, id, body));
      if (app.team && task?.[1] === "read" && !await store.one("SELECT 1 FROM workspaces WHERE id=? AND owner=?", workspace, id)) {
        const { m } = await app.team.task(workspace, id, field(body.id, "task"));
        requireThat(m.handoffGrant && m.project === body.project, "Task unavailable.", 403);
        const chat = await app.chats.read(m);
        const latest = await app.team.task(workspace, id, m.id);
        requireThat(latest.m.handoffGrant === m.handoffGrant, "Handoff changed.", 403);
        return json(chat);
      }
      if (action === "onboarding/setup") return json(await setupTicket(app, workspace, id, session.session.id));
      if (workflow) {
        if (!catalog.automationEvents && body.action === "scheduleCreate") {
          requireThat(["manual", "interval"].includes(body.data?.trigger?.type), "External automation events are disabled.", 403);
        }
        const receipt = await workflows.request(workflow[1], id, session.session.id, body);
        return json(receipt, ["queued","claimed"].includes(receipt.state) ? 202 : 200);
      }
      if (task) {
        const result = await api.desktopTask(task[1], workspace, id, session.session.id, body);
        if (task[1] === "receipt" && ["queued","claimed"].includes(result.state)) {
          result.workerOnline = (await store.one("SELECT expires FROM split_runtime WHERE id=1")).expires > Date.now() / 1000;
        }
        const pending = task[1] !== "receipt" && ["queued","claimed"].includes(result.state);
        return json(result, pending ? 202 : 200);
      }
      if (handoff) return json(await app.checkout.issue(action, workspace, id, body.plan, session.session.id));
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
