const ports = { "boat-api": "4719", "boat-billing": "4720", "boat-setup": "4721", "boat-worker": "4722" };

export async function environment({ ROLE, SHARED, ROLE_ENV, MAIL_TOKEN, BOAT_CREDENTIAL }) {
  if (!Object.hasOwn(ports, ROLE) || !SHARED?.CARBON_SPLIT_NAME || SHARED.CARBON_SPLIT_PROFILE !== "boat" ||
      SHARED.CARBON_BOAT_DELIVERY !== "1" || !ROLE_ENV) return null;
  const worker = ROLE === "boat-worker";
  const gate = worker ? "CARBON_BOAT_APPROVE" : "CARBON_BOAT_HOSTED_APPROVE";
  const settings = JSON.parse(ROLE_ENV);
  if (settings?.[gate] !== SHARED.CARBON_SPLIT_NAME ||
      Object.entries(settings).some(([k, v]) => !/^CARBON_[A-Z_]+$/.test(k) || typeof v !== "string" ||
        Object.hasOwn(SHARED, k) || k.endsWith("_PORT") || k === "CARBON_BOAT_SENDMAIL") ||
      (ROLE === "boat-api") !== !!MAIL_TOKEN || worker !== !!BOAT_CREDENTIAL) return null;
  const db = new URL(settings.CARBON_SPLIT_DATABASE_URL);
  if (!["postgres:", "postgresql:"].includes(db.protocol) || !db.hostname || db.hostname.includes("-pooler.") ||
      db.search !== "?sslmode=verify-full" || db.hash) return null;
  const port = worker ? "CARBON_BOAT_PREVIEW_PORT" : "CARBON_BOAT_LISTEN_PORT";
  const env = { ROLE, ROLE_ENV: JSON.stringify({ ...SHARED, ...settings, [port]: ports[ROLE] }) };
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
  constructor(container, bindings) {
    this.container = container;
    this.bindings = bindings;
  }

  ready() {
    return this.starting ??= this.start().finally(() => { this.starting = null; });
  }

  async start() {
    const container = this.container;
    const env = await environment(this.bindings).catch(() => null);
    if (!env) {
      if (container.running) container.signal(15);
      return null;
    }
    if (!container.running) container.start({ env, enableInternet: true });
    await container.setInactivityTimeout(180_000);
    const port = container.getTcpPort(8080);
    const deadline = Date.now() + 20_000;
    while (container.running && Date.now() < deadline) {
      const probe = await port.fetch("http://container/__carbon_ready", {
        redirect: "manual", signal: AbortSignal.timeout(1000),
      }).catch(() => null);
      await probe?.body?.cancel();
      if (probe?.status === 204) {
        if (probe.headers.get("x-carbon-instance") === env.INSTANCE) return port;
        container.signal(15);
        return null;
      }
      await scheduler.wait(200);
    }
    return null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || request.headers.get("x-carbon-host") !== url.host) return unavailable();
    const port = await this.ready();
    if (!port) return unavailable();
    url.protocol = "http:";
    url.host = "container";
    const forwarded = new Request(url, request);
    forwarded.headers.delete("host");
    return port.fetch(forwarded, { redirect: "manual" });
  }
}

export const unavailable = () => new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
