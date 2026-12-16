import { boatWindow } from "../boatWindow.mjs";

const ports = { "boat-api": "4719", "boat-billing": "4720", "boat-setup": "4721", "boat-worker": "4722" };
const secrets = {
  "boat-api": ["IDENTITY_SECRET", "DISPATCH_SECRET"],
  "boat-setup": ["ENCRYPTION_SECRET"],
  "boat-billing": ["BOAT_POLAR_TOKEN", "BOAT_POLAR_WEBHOOK", "BOAT_PROOF_PRIVATE_KEY"],
  "boat-worker": ["DISPATCH_SECRET", "WORKER_SECRET", "ENCRYPTION_SECRET"],
};
const common = ["SPLIT_NAME", "SPLIT_PROFILE", "SPLIT_URL", "BOAT_DELIVERY", "BOAT_PREVIEW_DOMAIN",
  "BOAT_POLAR_ORGANIZATION", "BOAT_PROOF_PUBLIC_KEY", "BOAT_PLUS_PRODUCT", "BOAT_PRO_PRODUCT", "BOAT_MAX_PRODUCT"];
const exact = (values, keys) => Object.keys(values).length === keys.length && keys.every(key => {
  const value = values[`CARBON_${key}`];
  return typeof value === "string" && value.length && !value.includes("\0");
});

export async function environment({ ROLE, SHARED, BUILD, ROLE_ENV, MAIL_TOKEN, BOAT_CREDENTIAL,
  INVITE_ONLY, DATABASE_TARGET, BETA_MODE, BETA_EMAILS, BOAT_WINDOW }) {
  if (!Object.hasOwn(ports, ROLE) || !/^[a-f0-9]{64}$/.test(BUILD) || !SHARED ||
      !exact(SHARED, common) || SHARED.CARBON_SPLIT_PROFILE !== "boat" ||
      SHARED.CARBON_BOAT_DELIVERY !== "1" || !ROLE_ENV) return null;
  const worker = ROLE === "boat-worker";
  if (BOAT_WINDOW !== undefined && (!worker || INVITE_ONLY !== true)) return null;
  const gate = worker ? "BOAT_APPROVE" : "BOAT_HOSTED_APPROVE";
  const settings = JSON.parse(ROLE_ENV);
  const name = SHARED.CARBON_SPLIT_NAME;
  const required = ["SPLIT_DATABASE_URL", gate, ...secrets[ROLE]];
  if (worker && settings?.CARBON_BOAT_PUBLISH_APPROVE === name) {
    required.push("BOAT_PUBLISH_APPROVE", "BOAT_APP_ID", "BOAT_APP_SLUG", "BOAT_APP_PRIVATE_KEY");
  }
  if (settings?.[`CARBON_${gate}`] !== name || !exact(settings, required) ||
      (ROLE === "boat-api") !== !!MAIL_TOKEN || worker !== !!BOAT_CREDENTIAL) return null;
  const db = new URL(settings.CARBON_SPLIT_DATABASE_URL);
  if (!["postgres:", "postgresql:"].includes(db.protocol) || !db.hostname || db.hostname.includes("-pooler.") ||
      decodeURIComponent(db.username) !== `carbon_${name.replaceAll("-", "_")}_${ROLE.slice(5)}` ||
      db.search !== "?sslmode=verify-full" || db.hash) return null;
  const port = worker ? "CARBON_BOAT_PREVIEW_PORT" : "CARBON_BOAT_LISTEN_PORT";
  const values = { ...SHARED, ...settings, [port]: ports[ROLE] };
  const env = { ROLE, BUILD, ROLE_ENV: JSON.stringify(values, Object.keys(values).sort()) };
  if (INVITE_ONLY !== undefined || DATABASE_TARGET !== undefined || BETA_MODE !== undefined || BETA_EMAILS !== undefined) {
    if (INVITE_ONLY !== true || !db.password || db.port || !/^\/[a-z][a-z0-9_]*$/.test(db.pathname) ||
        DATABASE_TARGET !== db.hostname + db.pathname) return null;
    if (ROLE === "boat-api") {
      if (!["login", "billing", "full"].includes(BETA_MODE) || typeof BETA_EMAILS !== "string" ||
          !BETA_EMAILS.trim() || BETA_EMAILS.includes("\0")) return null;
      Object.assign(env, { BETA_MODE, BETA_EMAILS });
    } else if (BETA_MODE !== undefined || BETA_EMAILS !== undefined) return null;
    if (worker) {
      if (settings.CARBON_BOAT_PUBLISH_APPROVE || typeof BOAT_WINDOW !== "string") return null;
      try {
        const window = boatWindow(BOAT_WINDOW, name);
        env.BOAT_WINDOW = JSON.stringify(window, Object.keys(window).sort());
      } catch { return null; }
    }
  }
  if (worker) env.BOAT_CREDENTIAL = BOAT_CREDENTIAL;
  if (ROLE === "boat-api") env.MAIL_TOKEN = MAIL_TOKEN;
  const bytes = new TextEncoder();
  if (Object.entries(env).some(([k, v]) => bytes.encode(k + v).length > 16000)) return null;
  const hash = await crypto.subtle.digest("SHA-256", bytes.encode(JSON.stringify(env)));
  const id = Array.from(new Uint8Array(hash, 0, 16), b => b.toString(16).padStart(2, "0")).join("");
  env.INSTANCE = `${id.slice(0, 8)}-${id.slice(8, 12)}-4${id.slice(13, 16)}-8${id.slice(17, 20)}-${id.slice(20)}`;
  return env;
}

export class RoleProcess {
  constructor(container, bindings, health) {
    this.container = container;
    this.bindings = bindings;
    this.health = health;
  }

  ready() {
    return this.starting ??= this.start().finally(() => { this.starting = null; });
  }

  async stop(state, reason) {
    if (!this.container.running) return null;
    if (!state?.stopping) {
      console.warn(`Stopping hosted role: ${reason}`);
      this.health.put("health", { stopping: Date.now() });
      this.container.signal(15);
    } else if (Date.now() - state.stopping >= 30_000) {
      this.health.put("health", { retry: Date.now() + 30_000 });
      await this.container.destroy();
    }
    return null;
  }

  async start() {
    const container = this.container;
    const env = await environment(this.bindings).catch(() => null);
    let state = this.health.get("health");
    if (!env || (state?.stopping && container.running)) return this.stop(state, "invalid bindings");
    if (state?.retry > Date.now()) return null;
    if (!container.running) {
      state = { since: Date.now(), retry: Date.now() + 30_000 };
      this.health.put("health", state);
      if (env.BOAT_WINDOW && this.bindings.PLAN_ALERT) {
        await container.interceptOutboundHttp("boat-alert.invalid", this.bindings.PLAN_ALERT);
      }
      container.start({ env, enableInternet: true });
      await container.setInactivityTimeout(180_000);
    }
    const since = state?.since ?? Date.now();
    const port = container.getTcpPort(8080);
    const deadline = Date.now() + 20_000;
    while (container.running && Date.now() < deadline) {
      const probe = await port.fetch("http://container/__carbon_ready", {
        redirect: "manual", signal: AbortSignal.timeout(1000),
      }).catch(() => null);
      await probe?.body?.cancel();
      if (probe?.status === 204) {
        if (probe.headers.get("x-carbon-build") !== env.BUILD) return this.stop(state, "build changed");
        if (probe.headers.get("x-carbon-instance") !== env.INSTANCE) return this.stop(state, "settings changed");
        await container.setInactivityTimeout(180_000);
        this.health.delete("health");
        return port;
      }
      await scheduler.wait(200);
    }
    if (container.running && Date.now() - since >= 90_000) return this.stop(state, "readiness timeout");
    this.health.put("health", container.running ? { since } : { retry: Date.now() + 30_000 });
    return null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || request.headers.get("x-carbon-host") !== url.host) return unavailable();
    if (this.bindings.ROLE === "boat-api" &&
        request.headers.get("x-carbon-stage") !== (this.bindings.BETA_MODE ?? null)) return unavailable();
    const port = await this.ready();
    if (!port) return unavailable();
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    forwarded.headers.delete("x-carbon-stage");
    return port.fetch(forwarded, { redirect: "manual" });
  }
}

export const unavailable = () => new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
