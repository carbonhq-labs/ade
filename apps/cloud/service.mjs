import { reviews } from "./reviews.mjs";
import { recordActivity, projectSettings, setWorkflow, usageRows } from "./settings.mjs";
import { projectConfig } from "./projectConfig.mjs";
import { transcript } from "./tasks.mjs";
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
import { automations } from "./automations.mjs";
import { crews, crewSchema } from "./crew.mjs";
import { artifacts } from "./artifacts.mjs";
import { taskActivity } from "./taskActivity.mjs";
import { taskApi } from "./taskApi.mjs";
import { shared } from "./shared.mjs";
import { machines } from "./machines.mjs";
import { deliveries, deliverySchema } from "./delivery.mjs";
import { leaseSchema } from "./leases.mjs";
import { jobSchema } from "./jobs.mjs";
import { recipeSchema, recipes } from "./recipes.mjs";
import { buildSchema, setupBuilds } from "./setupBuilds.mjs";
import { environmentSchema, environments } from "./environments.mjs";
import { toolsSchema } from "./machineTools.mjs";

export async function read(req, limit = 512 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    requireThat(size < limit, "Request too large.", 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function migrateCore(store, config) {
  await (await getMigrations(config)).runMigrations();
  await store.initialize();
  await store.exec(deliverySchema);
  await store.exec(leaseSchema);
  await store.exec(jobSchema);
  await store.exec(recipeSchema + buildSchema + environmentSchema + toolsSchema + crewSchema);
}

export function deleteWorkspaceData(store, builds, id) {
  return store.atomic(async () => {
    for (const table of ["machines", "projects", "transcripts"]) {
      await store.run(`DELETE FROM grants WHERE resource IN (SELECT id FROM ${table} WHERE workspace=?)`, id);
    }
    await store.run("DELETE FROM project_config WHERE project IN (SELECT id FROM projects WHERE workspace=?)", id);
    await builds.retire("project IN (SELECT id FROM projects WHERE workspace=?)", id);
    for (const table of ["task_labels", "transcripts", "usage", "machines", "projects", "invites", "sharing_defaults", "members"]) {
      await store.run(`DELETE FROM ${table} WHERE workspace=?`, id);
    }
    await store.run("DELETE FROM workspaces WHERE id=?", id);
  });
}

export async function service({ url, origins, file, databaseUrl, authSecret, polar, driver, social = {}, previewCode, stateless = false,
  publisher, webhookSecret, previewGateway }) {
  if (stateless && (!databaseUrl || !driver.disabled)) throw new Error("Workers require Postgres and disabled compute.");
  const store = open(file, databaseUrl);
  const config = {
    database: store.db, baseURL: url, trustedOrigins: origins, secret: authSecret,
    emailAndPassword: { enabled: true }, plugins: [bearer({ requireSignature: true })],
    socialProviders: social, account: { accountLinking: { enabled: false } }, telemetry: { enabled: false },
  };
  store.initializeSchema = !stateless;
  try {
    const mode = driver.disabled ? "preview" : driver.simulated ? "local" : "fleet";
    if (!stateless) {
      await store.exec("CREATE TABLE IF NOT EXISTS cloud_mode(id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL)");
      await store.run("INSERT INTO cloud_mode VALUES(1,?) ON CONFLICT(id) DO NOTHING", mode);
    }
    if ((await store.one("SELECT mode FROM cloud_mode WHERE id=1"))?.mode !== mode) {
      throw new Error("Use separate databases for the preview and the machine service.");
    }
    if (!stateless) await migrateCore(store, config);
  } catch (error) {
    await store.close();
    throw error;
  }
  if (typeof polar === "function") polar = await polar(store);
  const auth = betterAuth(config);
  const login = desktopLogin(auth, social, url, store);
  const handleAuth = toNodeHandler(auth);
  const billingApi = billing(store, polar, url);
  const models = await connections(store, authSecret);
  const configApi = projectConfig(store, authSecret);
  const setupEnabled = !!driver.setup && !driver.disabled && !driver.simulated && !previewCode && !polar.demo;
  const setup = recipes(store, models, authSecret, setupEnabled ? driver.github : async () => {
    throw new Refusal(503, "Repository setup sync requires a private Boat worker.");
  });
  const builds = setupBuilds(store, driver, setup, setupEnabled);
  const environment = environments(store, configApi, setup, builds, driver);
  const publishing = !!publisher && !driver.disabled && !driver.simulated && !previewCode;
  const delegation = setupEnabled && !!driver.reader && !!driver.requiresModel;
  const activityEnabled = !driver.disabled && !previewCode;
  const activity = taskActivity(store, driver, activityEnabled);
  const fleet = machines(store, driver, models, environment, {
    activity,
    crewPins: delegation ? id => crew.pins(id) : null,
    removeCrew: delegation ? m => crew.remove(m) : null,
    tools: setupEnabled, pauseDelivery: id => delivery?.pause("id=?", id),
    authSecret, builds, checkout: publishing ? (m, repo, info) => delivery.checkout(m, repo, info) : null,
    pendingCompletion: id => store.one(`SELECT 1 FROM schedule_runs WHERE machine=? AND finished IS NULL
      UNION ALL SELECT 1 FROM review_rounds WHERE machine=? AND state IN ('Reviewing','Sending','Publishing')
      UNION ALL SELECT 1 FROM crew_items WHERE machine=? AND state IN ('Starting','Sending','Running','Revoked') LIMIT 1`, id, id, id),
  });
  const delivery = publishing ? deliveries({ store, fleet, driver, models, publisher, authSecret, webhookSecret, activity }) : null;
  const ports = setupEnabled && driver.previewPort && previewGateway
    ? previewGateway({ url, store, fleet, driver, environment }) : null;
  const collaborate = await shared(store, fleet);
  const catalog = { preview: !!previewCode, compute: !driver.disabled, publishing, lifecycle: !driver.disabled, jobs: fleet.jobEnabled,
    artifacts: true, artifactCapture: setupEnabled && !!driver.captureArtifact, taskActivity: activityEnabled, apiAccess: activityEnabled,
    checkoutReviews: setupEnabled && !!driver.reviewCheckout, automationEvents: setupEnabled && !!driver.requiresModel, delegation,
    inspection: setupEnabled && !!driver.inspect, handoff: setupEnabled && !!driver.capture && !!driver.restore, portPreviews: !!ports,
    projectSetup: true, setupBuilds: setupEnabled && driver.savedSnapshots !== false,
    agents: driver.simulated ? { claude_code: agents.claude_code } : agents, plans, sizes: driver.sizes ?? sizes,
    providers: Object.keys(social), local: !!driver.simulated, demo: !!polar.demo };
  const api = taskApi(store, fleet, models, catalog, authSecret);
  const scheduler = await automations(store, fleet, catalog, { models, authSecret, url });
  const crew = crews(store, fleet, models, catalog, authSecret, activity);
  const artifact = artifacts(store, fleet, authSecret, catalog.artifactCapture, activity);
  const removeMember = (workspace, member) => store.atomic(async () => {
    await store.one("SELECT id FROM workspaces WHERE id=?" + store.lock, workspace);
    await store.removeMember(workspace, member);
    await crew.revoke(workspace);
  });
  const reviewer = reviews(store, fleet, models, catalog, driver.github ?? (driver.simulated ? async () => {
    throw new Refusal(409, "GitHub publishing needs a connected Cloud worker.");
  } : undefined), authSecret);
  async function dispatch(action, user, data, session) {
    const uid = user.id;
    if (action === "overview") {
      const versions = await store.hasPlan(uid) ? await models.versions(uid) : {};
      const workspaces = await store.overview(uid, driver.requiresModel ? async (owner, provider) => !await models.read(owner, provider) : undefined);
      await delivery?.annotate(workspaces, uid);
      if (catalog.lifecycle) await fleet.annotate(workspaces, uid);
      if (activityEnabled) await activity.annotate(workspaces, uid);
      return {
        ...catalog, user: { id: uid, name: user.name, email: user.email }, connections: Object.keys(versions), versions,
        workspaces,
      };
    }
    if (action === "connect" || action === "disconnect") {
      requireThat(driver.requiresModel, "This service has no connections.");
      requireThat(providers.includes(data.provider), "Unknown provider.");
      if (action === "connect") {
        const checkPlan = async () => requireThat(await store.hasPlan(uid), "Join a paid workspace to connect a provider.", 402);
        await checkPlan();
        const key = driver.simulated ? "sk-ant-api-demo-fixture" : field(data.key, "API key", 512);
        const version = await models.save(uid, data.provider, key, async (id, value) => {
          await driver.verify?.(id, value);
          await checkPlan();
        });
        await scheduler.connectionChanged(uid, data.provider);
        if (data.provider === "github") await delivery?.pause("creator=?", uid);
        return { version };
      }
      await models.remove(uid, data.provider);
      await scheduler.connectionChanged(uid, data.provider);
      await delivery?.pause("creator=? AND (?='github' OR \"modelProvider\"=?)", uid, data.provider, data.provider);
      await fleet.sweep(false, false, { creator: uid, modelProvider: data.provider });
      return;
    }
    if (action === "workspace") return store.create(field(data.name, "workspace name"), uid);
    if (action === "join") return store.join(field(data.code, "invitation"), uid, user.email);
    const id = field(data.workspace, "workspace");
    const w = await store.access(id, uid, ["checkout", "portal", "sync", "role", "rename", "sharingDefault", "deleteWorkspace", "issueSource", "workflow"].includes(action));
    w.admin = w.owner === uid || await store.admin(id, uid);
    if (["apiKeyList","apiKeyCreate","apiKeyRevoke"].includes(action)) return api.manage(action, id, uid, data);
    if (["invite", "revoke", "remove", "activity"].includes(action)) requireThat(w.admin, "Only workspace admins can do that.", 403);
    if (action === "checkout") return billingApi.checkout(id, data.plan);
    if (action === "sync") {
      await billingApi.sync(id);
      await fleet.sweep(false, false, { workspace: id });
      return;
    }
    if (action === "portal") return billingApi.portal(w);
    if (action === "deleteWorkspace" || action === "leave") {
      requireThat(data.confirm === w.name, "Type the workspace name to confirm.");
      if (action === "leave") {
        requireThat(uid !== w.owner, "The owner must remain a member.", 403);
        requireThat(!await store.one("SELECT 1 FROM machines WHERE workspace=? AND creator=? AND state NOT IN ('stopped','deleted')", id, uid),
          "Stop your machines before leaving.", 409);
        await removeMember(id, uid);
        await store.atomic(() => builds.retire("creator=? AND project IN (SELECT id FROM projects WHERE workspace=?)", uid, id));
        await delivery?.pause("workspace=? AND creator=?", id, uid);
        await fleet.sweep(false, false, { workspace: id, creator: uid });
        return;
      }
      return billingApi.remove(id, async () => {
        await fleet.discardStopped(id);
        await deleteWorkspaceData(store, builds, id);
      });
    }
    store.paid(w);
    if (["taskFeed","taskMarkRead","taskFollow"].includes(action)) return activity.dispatch(action, w, uid, data);
    if (action.startsWith("artifact")) return artifact(action, w, user, data);
    if (action.startsWith("preview")) {
      requireThat(ports, "Private previews are unavailable.", 403);
      return ports.dispatch(action, w, user, data, session);
    }
    if (action.startsWith("delivery")) {
      requireThat(delivery, "GitHub publishing is not enabled on this service.", 403);
      await fleet.requireSettled(field(data.id, "machine"));
      return delivery.dispatch(action, w, user, data);
    }
    if (driver.disabled && ["create", "resume", "stop", "delete", "read", "send", "canvasAgent", "scheduleRun", "scheduleEnable", "scheduleCreate"].includes(action)) {
      throw new Refusal(503, "Cloud machines are disabled in this preview.");
    }
    if (action === "activity") return store.all("SELECT id,actor,action,created FROM workspace_log WHERE workspace=? ORDER BY created DESC LIMIT 300", id);
    if (action === "usage") return usageRows(store, w, uid);
    if (action === "workflow") return setWorkflow(store, w, data);
    if (action === "role") {
      const member = field(data.member, "member");
      requireThat(member !== w.owner && ["member","admin"].includes(data.role), "Choose a member and role.");
      return store.atomic(async () => {
        await store.access(id, uid, true, true);
        await store.access(id, member);
        await store.run("INSERT INTO member_details VALUES(?,?,?,NULL) ON CONFLICT(workspace,member) DO UPDATE SET role=excluded.role", id, member, data.role);
      });
    }
    if (action === "projectSettings") return store.atomic(async () => {
      await store.access(id, uid, false, true);
      await projectSettings(store, w, uid, data, catalog);
      if (data.branch !== undefined || data.archived) await scheduler.resourceChanged(id, field(data.id, "project"));
    });
    if (action.startsWith("transcript")) return transcript(store, w, uid, action, data);
    if (action === "reviewSettings") return reviewer.dispatch(w, uid, data);
    if (action === "projectFiles") return configApi.files(w, uid, data);
    if (action === "projectSetup") {
      const result = await setup.dispatch(w, uid, data);
      return { ...result, builds: await builds.list(data.project, uid) };
    }
    if (action === "projectBuild") return builds.start(w, uid, data, fleet);
    if (action === "projectConfig") {
      const result = await configApi.dispatch(w, uid, data);
      if (data.edit === "variable" || data.edit === "mcp") await fleet.sweep(false, false,
        { workspace: id, project: data.project, creator: data.edit === "variable" && data.shared ? null : uid });
      return result;
    }
    if (action.startsWith("schedule")) return scheduler.dispatch(action, w, user, data);
    if (action.startsWith("crew")) return crew.dispatch(action, w, user, data);
    if (action.startsWith("shared") || action.startsWith("canvas")) return collaborate(action, w, user, data);
    if (action === "issueSource") {
      const source = field(data.id, "source", 180);
      requireThat(data.tracker === "github" ? /^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i.test(source)
        : data.tracker === "linear" && /^[a-z0-9-]+$/i.test(source), "Choose a repository or Linear team.");
      if (data.remove === true) await store.run("DELETE FROM issue_sources WHERE workspace=? AND tracker=? AND id=?", id, data.tracker, source);
      else await store.run("INSERT INTO issue_sources VALUES(?,?,?,?) ON CONFLICT(workspace,tracker,id) DO UPDATE SET name=excluded.name", id, data.tracker, source, field(data.name, "source name", 180));
      return;
    }
    if (action === "rename") {
      await store.run("UPDATE workspaces SET name=? WHERE id=?", field(data.name, "workspace name"), id);
      return;
    }
    if (action === "sharingDefault" || action === "mySharing") {
      const mine = action === "mySharing";
      if (mine && data.audience === "inherit") {
        await store.run("DELETE FROM sharing_defaults WHERE workspace=? AND member=?", id, uid);
      } else {
        requireThat(["private", "workspace"].includes(data.audience), "Choose a sharing default.");
        await store.run("INSERT INTO sharing_defaults VALUES(?,?,?) ON CONFLICT(workspace,member) DO UPDATE SET audience=excluded.audience", id, mine ? uid : "", data.audience);
      }
      return;
    }
    if (action === "revoke") {
      await store.run("DELETE FROM invites WHERE workspace=? AND token=?", id, field(data.id, "invitation"));
      return;
    }
    if (action === "invite") {
      const emails = data.emails ? [...new Set(field(data.emails, "emails", 4000).toLowerCase().split(/[,\s]+/).filter(Boolean))] : [];
      requireThat(emails.length <= 25 && emails.every(e => /^[^@]+@[^@]+[.][^@]+$/.test(e)), "Enter up to 25 email addresses.");
      return store.atomic(async () => {
        await store.run("DELETE FROM invites WHERE expires<=?", now());
        const codes = [];
        for (const email of emails.length ? emails : [""]) {
          const code = secret();
          await store.run("INSERT INTO invites VALUES(?,?,?)", hash(code), id, now() + 86400);
          if (email) await store.run("INSERT INTO invite_targets VALUES(?,?)", hash(code), email);
          codes.push({ email, code });
        }
        return emails.length ? { codes } : { code: codes[0].code };
      });
    }
    if (action === "remove") {
      const member = field(data.member, "member");
      requireThat(member !== uid && member !== w.owner, "The owner must remain a member.");
      requireThat(w.owner === uid || !await store.admin(id, member), "Only the owner can remove admins.", 403);
      await removeMember(id, member);
      await store.atomic(() => builds.retire("creator=? AND project IN (SELECT id FROM projects WHERE workspace=?)", member, id));
      await delivery?.pause("workspace=? AND creator=?", id, member);
      await fleet.sweep(false, false, { workspace: id, creator: member });
      return;
    }
    if (action === "project") {
      const repo = data.repo ? field(data.repo, "GitHub repository", 180) : "";
      requireThat(!repo || /^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i.test(repo), "Use a GitHub repository such as owner/repo.");
      const project = randomUUID();
      return store.atomic(async () => {
        await store.run("INSERT INTO projects VALUES(?,?,?,?,?)", project, id, uid, repo, data.audience === "workspace" ? "workspace" : "private");
        await projectSettings(store, w, uid, { id: project, name: data.name || repo }, catalog);
        if (data.audience === "specific") await store.share(w, uid, project, "specific", data.users);
        return { id: project };
      });
    }
    if (action === "share") {
      const resource = field(data.id, "resource");
      await fleet.share(w, uid, resource, data.audience, data.users, async (workspace, id) => {
        await crew.share(workspace, id, data.audience);
        await scheduler.resourceChanged(workspace, id);
      });
      await delivery?.pause("workspace=? AND (id=? OR (project=? AND creator!=?))", id, resource, resource, uid);
      await fleet.sweep(false, false, { workspace: id, project: resource });
      return;
    }
    return fleet.act(w, user, action, data);
  }
  async function deliver(body, headers) {
    await billingApi.webhook(body, headers);
    await fleet.sweep(false, true);
  }
  const handle = async (req, res) => {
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
        res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, Last-Event-ID, X-Carbon-Preview");
        res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
        res.setHeader("Access-Control-Expose-Headers", "set-auth-token");
        res.setHeader("Vary", "Origin");
      }
      if (req.method === "OPTIONS") return res.writeHead(204).end();
      const path = new URL(req.url, url).pathname;
      if (path.startsWith("/api/v1/")) return await api.handle(req, res, path, read, json);
      requireThat(!/^Bearer\s+sk-carbon-/i.test(req.headers.authorization ?? ""), "Sign in again.", 401);
      if (path === "/health") {
        await store.one("SELECT 1 FROM workspaces LIMIT 1");
        return json({ ok: true });
      }
      if (previewCode && path.startsWith("/api/auth/")) {
        requireThat(["/api/auth/sign-up/email", "/api/auth/sign-in/email", "/api/auth/sign-out", "/api/auth/update-user", "/api/auth/change-password", "/api/auth/revoke-other-sessions"].includes(path), "Email sign-in only.", 403);
        if (path === "/api/auth/sign-up/email") requireThat(req.headers["x-carbon-preview"] === previewCode, "Check your preview code.", 403);
      }
      if (path.startsWith("/login/")) return await login(req, res, path);
      if (path.startsWith("/api/auth/")) return await handleAuth(req, res);
      if (path === "/return") return res.end("Return to Carbon to see your plan.");
      if (path === "/plans") return json(catalog);
      if (polar.demo && path.startsWith("/fixture/")) return await polar.demo(req, res, deliver);
      requireThat(req.method === "POST", "Use POST.", 405);
      const event = /^\/automation-events\/([a-f0-9-]{36})$/.exec(path);
      if (event) {
        requireThat(catalog.automationEvents, "Automation unavailable.", 404);
        const result = await scheduler.receive(event[1], req.headers, await read(req, 256 * 1024 + 1));
        return json(result, result.challenge === undefined ? 202 : 200);
      }
      if (path === "/github/events") {
        requireThat(delivery, "GitHub publishing is disabled.", 403);
        await delivery.webhook(await read(req, 5 * 1024 * 1024), req.headers);
        return json({});
      }
      const body = (await read(req, path === "/handoffRestore" ? 3 * 1024 * 1024 :
        ["/artifactCreate", "/artifactReplace"].includes(path) ? 12 * 1024 * 1024 :
        ["/projectFiles", "/canvasSave", "/sharedWrite", "/transcriptSync"].includes(path) ? 24 * 1024 * 1024 : undefined)).toString("utf8");
      if (path === "/polar") {
        await deliver(body, req.headers);
        return json({});
      }
      requireThat(req.headers["content-type"]?.startsWith("application/json"), "Send JSON.", 415);
      const session = await auth.api.getSession({ headers: new Headers({ authorization: req.headers.authorization ?? "" }) });
      requireThat(session?.user, "Sign in again.", 401);
      const data = JSON.parse(body);
      requireThat(data && typeof data === "object", "Expected an object.");
      if (path === "/accountDetails") {
        const headers = new Headers({ authorization: req.headers.authorization });
        const sessions = await auth.api.listSessions({ headers });
        const accounts = await auth.api.listUserAccounts({ headers });
        if (data.revoke) {
          const target = sessions.find(s => s.id === data.revoke && s.id !== session.session.id);
          requireThat(target, "Select another session.");
          await auth.api.revokeSession({ headers, body: { token: target.token } });
        }
        return json({
          providers: accounts.map(a => a.providerId),
          sessions: sessions.filter(s => s.id !== data.revoke).map(s => ({ id: s.id, current: s.id === session.session.id,
            created: s.createdAt, expires: s.expiresAt, device: s.userAgent })),
        });
      }
      const action = path.slice(1);
      const result = await dispatch(action, session.user, data, session.session);
      await recordActivity(store, action, session.user.id, data, result).catch(() => console.error("Couldn’t record workspace event"));
      json(result);
    } catch (error) {
      if (res.headersSent) return res.end();
      if (error instanceof Refusal) return json({ message: error.message }, error.status);
      if (error instanceof SyntaxError) return json({ message: "Invalid request." }, 400);
      console.error("Cloud request failed", error.name, error.code ?? error.statusCode ?? "");
      json({ message: "Cloud couldn’t complete the request. Try again." }, 502);
    }
  };
  if (stateless) return { handle, close: store.close };
  const server = createServer(handle);
  await builds.recover();
  await fleet.sweep();
  await reviewer.recover();
  await crew.recover();
  let crewWork, crewCompletion;
  let collecting, nextCollection = 0;
  let reviewWork;
  let reviewCompletion;
  let deliveryWork;
  let scheduleWork;
  let scheduleCompletion;
  let setupWork;
  let nextSetup = 0;
  const cleanups = new Set();
  const timer = setInterval(() => {
    if (activityEnabled && !collecting && now() >= nextCollection) {
      nextCollection = now() + 15;
      collecting = activity.tick().catch(() => console.error("Couldn’t update task activity")).finally(() => { collecting = null; });
    }
    if (setupEnabled && !setupWork && now() >= nextSetup) {
      nextSetup = now() + 60;
      setupWork = builds.tick(fleet).catch(() => console.error("Could not check project setups")).finally(() => { setupWork = null; });
    }
    if (delivery) deliveryWork ??= delivery.tick().catch(() => console.error("Couldn’t sync task pull requests")).finally(() => { deliveryWork = null; });
    reviewCompletion ??= reviewer.complete().catch(() => console.error("Couldn’t finish reviews")).finally(() => { reviewCompletion = null; });
    scheduleCompletion ??= scheduler.complete().catch(() => console.error("Couldn’t finish automations")).finally(() => { scheduleCompletion = null; });
    crewCompletion ??= crew.complete().catch(() => console.error("Couldn’t collect crew reports")).finally(() => { crewCompletion = null; });
    crewWork ??= crew.provision().catch(() => console.error("Couldn’t start delegated work")).finally(() => { crewWork = null; });
    reviewWork ??= reviewer.provision().catch(() => console.error("Couldn’t check reviews")).finally(() => { reviewWork = null; });
    const cleanup = fleet.sweep(false, true).catch(() => console.error("Cleanup failed")).finally(() => cleanups.delete(cleanup));
    cleanups.add(cleanup);
    scheduleWork ??= scheduler.provision().catch(() => console.error("Couldn’t run automations")).finally(() => { scheduleWork = null; });
  }, 5000);
  timer.unref();
  let closing;
  async function shutdown() {
    clearInterval(timer);
    await api.close();
    if (ports?.server.listening) await new Promise(resolve => ports.server.close(resolve));
    await new Promise(resolve => server.close(resolve));
    await Promise.all([...cleanups, collecting, crewWork, crewCompletion, reviewWork, reviewCompletion, deliveryWork, scheduleWork, scheduleCompletion, setupWork, builds.close()]);
    await fleet.sweep(true);
    await driver.close?.();
    await store.close();
  }
  return { server, previewServer: ports?.server, store, fleet, scheduler, crew, activity, reviewer, delivery, builds, close: () => closing ??= shutdown() };
}

export async function listen(app, port, host = "127.0.0.1") {
  app.server.listen(port, host, () => console.log(`Carbon Cloud listening on ${host}:${port}`));
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => void app.close());
}
