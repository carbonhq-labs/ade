const signIn = "/api/auth/sign-in/email";
const signOut = "/api/auth/sign-out";
const loginPaths = new Set([signIn, signOut, "/plans", "/overview", "/onboarding/start",
  "/onboarding/finish", "/onboarding/workspace"]);
const auth = new Set([signIn, "/api/auth/sign-out", "/onboarding/start", "/onboarding/finish",
  "/onboarding/workspace", "/onboarding/setup"]);
const actions = new Set(["/overview", "/checkout", "/portal", "/team/revoke", "/apiKeyCreate", "/apiKeyList", "/apiKeyRevoke"]);
const tasks = new Set(["/desktop/create", "/desktop/reply", "/desktop/receipt", "/desktop/read",
  "/workflows/submit", "/workflows/receipt", "/api/v1/tasks"]);
const reads = new Set(["/plans", "/health", "/return", "/api/v1/usage"]);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const webhook = ["webhook-id", "webhook-timestamp", "webhook-signature"];
const workerClient = "2a06:98c0:3600::103";
const previewMethods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const native = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];
const cors = ["vary", "access-control-allow-origin", "access-control-allow-headers",
  "access-control-allow-methods", "access-control-expose-headers"];
const security = {
  "cache-control": "no-store", "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
};

function domain(name) {
  return typeof name === "string" && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(name) &&
    !/(^|\.)(localhost|local|internal|invalid|workers\.dev|pages\.dev)$/.test(name);
}

function address(ip) {
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(ip)) return ip.split(".").every(n => Number(n) <= 255 && String(Number(n)) === n);
  return /^[\da-f:]{2,39}$/i.test(ip) && URL.canParse(`https://[${ip}]/`);
}

function configured(env, ips) {
  const { DEPLOYMENT, ACTIVATE, API_ORIGIN, PREVIEW_DOMAIN } = env;
  const host = new URL(API_ORIGIN).hostname;
  const site = name => name.split(".").slice(-2).join(".");
  const roles = [env.API, env.BILLING, env.SETUP, env.PREVIEW];
  const limits = [env.API_LIMIT, env.AUTH_LIMIT, env.PREVIEW_LIMIT];
  return typeof DEPLOYMENT === "string" && /^[a-z0-9][a-z0-9-]{2,44}$/.test(DEPLOYMENT) &&
    (env.INVITE_ONLY === undefined && env.BETA_MODE === undefined ||
      env.INVITE_ONLY === true && ["login", "billing", "full"].includes(env.BETA_MODE)) &&
    env.BETA_EMAILS === undefined &&
    ACTIVATE === DEPLOYMENT && DEPLOYMENT !== "replace-me" &&
    API_ORIGIN === `https://${host}` && domain(host) && host.length <= 253 &&
    domain(PREVIEW_DOMAIN) && PREVIEW_DOMAIN.length <= 220 && site(host) !== site(PREVIEW_DOMAIN) &&
    ips.every(address) && roles.every(role => typeof role?.fetch === "function") && new Set(roles).size === roles.length &&
    limits.every(limit => typeof limit?.limit === "function") && new Set(limits).size === limits.length;
}

function route(path, preview) {
  if (preview) {
    if (path === "/_carbon/open") return { service: "PREVIEW", method: "GET" };
    if (path === "/_carbon/redeem") return { service: "PREVIEW", method: "POST", max: 43 };
    if (!path.startsWith("/_carbon/")) return { service: "PREVIEW", max: 1024 * 1024 };
    return;
  }
  if (path === "/polar") return { service: "BILLING", method: "POST", max: 512 * 1024 - 1 };
  if (/^\/handoff\/[\w-]{43}$/.test(path)) return { service: "BILLING", method: "GET" };
  if (path === "/provision") return { service: "SETUP", method: "POST", max: 128 * 1024 - 1 };
  if (auth.has(path) || actions.has(path)) return { service: "API", method: "POST", max: 16 * 1024 - 1 };
  const task = /^\/api\/v1\/tasks\/([^/]+)\/(events|replies)$/.exec(path);
  if (task && !uuid.test(task[1])) return;
  if (tasks.has(path) || task?.[2] === "replies") return { service: "API", method: "POST", max: 100 * 1024 - 1 };
  const receipt = /^\/api\/v1\/requests\/([^/]+)$/.exec(path);
  if (reads.has(path) || task?.[2] === "events" || (receipt && uuid.test(receipt[1]))) return { service: "API", method: "GET" };
}

function deny(status) {
  return Response.json({ message: "Cloud request unavailable." }, { status, headers: security });
}

function select(source, fields) {
  const headers = new Headers();
  for (const name of fields) if (source.has(name)) headers.set(name, source.get(name));
  return headers;
}

async function upload(request, max) {
  const length = request.headers.get("content-length");
  if (length !== null && !/^(0|[1-9]\d*)$/.test(length)) return deny(400);
  if (Number(length) > max) return deny(413);
  if (!request.body) return Number(length) ? deny(400) : null;
  const reader = request.body.getReader();
  const body = new Uint8Array(length ?? max);
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > body.length) {
      reader.cancel().catch(() => {});
      return deny(size + value.length > max ? 413 : 400);
    }
    body.set(value, size);
    size += value.length;
  }
  if (length !== null && size !== Number(length)) return deny(400);
  return size ? body.subarray(0, size) : null;
}

function respond(response, url, service) {
  const { status, headers: source, body } = response;
  const path = url.pathname;
  const headers = new Headers(security);
  const location = source.get("location");
  if (service === "BILLING") {
    if (status >= 400) return deny(status);
    if (path === "/polar") return status === 204 ? new Response(null, { status, headers }) : deny(502);
    if (status !== 303 || !/^https:\/\/polar\.sh\/(checkout\/[\w-]+|[\w-]+\/portal\/?\?customer_session_token=[\w-]+)$/.test(location)) {
      return deny(502);
    }
    headers.set("location", location);
    return new Response(null, { status, headers });
  }
  if (service === "PREVIEW") {
    if (path === "/_carbon/redeem" && status < 400 && status !== 204) return deny(502);
    if (location) {
      const target = new URL(location, url);
      if (target.origin !== url.origin || target.username || target.password || target.pathname.startsWith("//")) return deny(502);
      headers.set("location", target.pathname + target.search + target.hash);
    }
    if (path === "/_carbon/redeem" && status === 204) {
      const cookie = source.get("set-cookie");
      if (!/^__Host-carbon=[\w-]{43}; Path=\/; Max-Age=1800; Secure; HttpOnly; SameSite=Strict$/.test(cookie)) return deny(502);
      headers.set("set-cookie", cookie);
    }
    headers.set("content-security-policy", source.get("content-security-policy") ?? "worker-src 'none'; frame-ancestors 'none'");
    for (const name of ["content-language", "content-range", "accept-ranges", "cross-origin-opener-policy",
      "cross-origin-resource-policy"]) if (source.has(name)) headers.set(name, source.get(name));
  } else {
    if (status >= 300 && status < 400) return deny(502);
    for (const name of cors) if (source.has(name)) headers.set(name, source.get(name));
    if (path === signIn && status === 200 && source.has("set-auth-token")) headers.set("set-auth-token", source.get("set-auth-token"));
  }
  if (source.has("content-type")) headers.set("content-type", source.get("content-type"));
  if (source.get("content-type")?.startsWith("text/event-stream")) headers.set("cache-control", "no-store, no-transform");
  return new Response(body, { status, headers });
}

export default {
  async fetch(request, env) {
    try {
      const ips = env.BETA_IPS.split(",").map(ip => ip.trim());
      if (!configured(env, ips)) return deny(503);
      const url = new URL(request.url);
      const { method, headers: incoming } = request;
      const { pathname: path, host } = url;
      const preview = /^[0-9a-f]{32}\./.test(host) && host.slice(33) === env.PREVIEW_DOMAIN;
      if (url.protocol !== "https:" || (!preview && url.origin !== env.API_ORIGIN) ||
          (incoming.has("host") && incoming.get("host").toLowerCase() !== host)) return deny(421);
      if (request.url !== url.origin + path + url.search || request.url.includes("\\") ||
          path.startsWith("//") || (!preview && (path.includes("%") || path.includes("//")))) return deny(400);
      if (url.search && (preview ? path.startsWith("/_carbon/") : path !== "/return")) return deny(404);
      const ip = incoming.get("cf-connecting-ip");
      const polar = !preview && path === "/polar" && method === "POST";
      if (!address(ip) || incoming.has("cf-worker") || ip === workerClient || (!polar && !ips.includes(ip))) return deny(403);
      if (env.INVITE_ONLY && env.BETA_MODE !== "full" &&
          (preview || !(loginPaths.has(path) || polar && env.BETA_MODE === "billing"))) return deny(404);
      const target = route(path, preview);
      if (!target) return deny(404);
      const { service } = target;
      const desktop = service === "API" || service === "SETUP";
      const options = desktop && method === "OPTIONS";
      const requested = options ? incoming.get("access-control-request-method") ?? target.method : method;
      if (target.method ? requested !== target.method : !previewMethods.has(method)) return deny(405);
      if (incoming.has("upgrade") || incoming.has("content-encoding")) return deny(415);
      const limiter = preview ? env.PREVIEW_LIMIT : auth.has(path) ? env.AUTH_LIMIT : env.API_LIMIT;
      const bucket = !env.INVITE_ONLY ? ip : path === signOut ? `logout:${method}:${ip}` : options ? `options:${ip}` : ip;
      const { success } = await limiter.limit({ key: bucket });
      if (success !== true) return deny(success === false ? 429 : 503);

      let headers;
      const origin = incoming.get("origin");
      if (desktop) {
        if (origin !== null && origin !== env.API_ORIGIN && !native.includes(origin)) return deny(403);
        if (method === "POST" && !/^application\/json(?:;|$)/i.test(incoming.get("content-type"))) return deny(415);
        headers = select(incoming, ["origin", "authorization", "content-type"]);
        if (path.endsWith("/events") && incoming.has("last-event-id")) headers.set("last-event-id", incoming.get("last-event-id"));
      } else if (preview) {
        if (origin !== url.origin && (origin !== null || !["GET", "HEAD"].includes(method))) return deny(403);
        if (incoming.has("service-worker") || /^(serviceworker|sharedworker)$/i.test(incoming.get("sec-fetch-dest"))) return deny(403);
        headers = select(incoming, ["origin", "accept", "accept-language", "content-type", "range", "sec-fetch-dest"]);
        const cookie = incoming.get("cookie")?.match(/(?:^|; *)(__Host-carbon=[\w-]{43})(?:$|;)/);
        if (cookie) headers.set("cookie", cookie[1]);
      } else {
        if (polar && !webhook.every(name => incoming.get(name))) return deny(400);
        headers = select(incoming, polar ? ["content-type", ...webhook] : []);
      }
      headers.set("x-carbon-host", host);
      if (service === "API" && env.INVITE_ONLY) headers.set("x-carbon-stage", env.BETA_MODE);
      const max = options || ["GET", "HEAD"].includes(method) ? 0 : target.max;
      const body = await upload(request, max);
      if (body instanceof Response) return body;
      if (path === "/_carbon/redeem" && body?.length !== 43) return deny(400);
      const upstream = new Request(request.url, { method, headers, body, redirect: "manual", cache: "no-store", signal: request.signal });
      const response = await env[service].fetch(upstream);
      return respond(response, url, service);
    } catch {
      return deny(503);
    }
  },
};
