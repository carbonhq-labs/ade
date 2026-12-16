import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { boatWindow } from "../../boatWindow.mjs";

const ports = { "boat-api": "4719", "boat-billing": "4720", "boat-setup": "4721", "boat-worker": "4722" };

export function settings(image, { ROLE, ROLE_ENV, INSTANCE, BOAT_CREDENTIAL, MAIL_TOKEN, BETA_MODE, BETA_EMAILS, BOAT_WINDOW }) {
  const env = JSON.parse(ROLE_ENV);
  const worker = ROLE === "boat-worker";
  if (!Object.hasOwn(ports, ROLE) || image !== (worker ? "worker" : "service") ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(INSTANCE) ||
      !env || typeof env !== "object" || Array.isArray(env) ||
      Object.entries(env).some(([k, v]) => !/^CARBON_[A-Z0-9_]+$/.test(k) || typeof v !== "string" || !v || v.includes("\0")) ||
      env.CARBON_SPLIT_PROFILE !== "boat" || env.CARBON_BOAT_DELIVERY !== "1" || env.CARBON_BOAT_SENDMAIL ||
      (BOAT_WINDOW !== undefined && (!worker || !boatWindow(BOAT_WINDOW, env.CARBON_SPLIT_NAME))) ||
      ((BETA_MODE !== undefined || BETA_EMAILS !== undefined) && (ROLE !== "boat-api" ||
        !["login", "billing", "full"].includes(BETA_MODE) || typeof BETA_EMAILS !== "string" || !BETA_EMAILS.trim())) ||
      env[worker ? "CARBON_BOAT_PREVIEW_PORT" : "CARBON_BOAT_LISTEN_PORT"] !== ports[ROLE] ||
      (worker ? !/^[!-~]{20,}$/.test(BOAT_CREDENTIAL) : BOAT_CREDENTIAL !== undefined) ||
      (ROLE === "boat-api" ? !/^re_[\w-]{20,}$/.test(MAIL_TOKEN) : MAIL_TOKEN !== undefined)) {
    throw new Error("Invalid container role settings.");
  }
  return { ROLE, ...env };
}

export function sendmail(token, send = fetch) {
  return async ({ email, code }) => {
    const response = await send("https://api.resend.com/emails", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "Carbon <verify@carbonhq.sh>", to: [email], subject: "Verify your Carbon email",
        text: `Enter this code in Carbon within 10 minutes:\n\n${code}\n\nIf you did not request it, ignore this email.\n` }),
    });
    const result = await response.json();
    if (!response.ok || typeof result?.id !== "string" || !result.id.trim()) throw new Error("Mail submission failed.");
  };
}

export async function reportBoatLimit(send = fetch) {
  const response = await send("http://boat-alert.invalid/limit", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
  });
  if (response.status !== 204) throw new Error("Boat plan alert unavailable.");
}

export function edge(server, env, instance, build) {
  const handlers = server.listeners("request");
  if (handlers.length !== 1) throw new Error("Expected a single role handler.");
  const [handle] = handlers;
  const origin = new URL(env.CARBON_SPLIT_URL).host;
  server.off("request", handle);
  server.on("request", (req, res) => {
    const host = req.headers["x-carbon-host"];
    if (req.url === "/__carbon_ready" && req.method === "GET" && host === undefined) {
      res.setHeader("Cache-Control", "no-store");
      if (!server.listening) return res.writeHead(503).end();
      return res.writeHead(204, { "x-carbon-instance": instance, "x-carbon-build": build }).end();
    }
    if (req.url === "/__carbon_ready") return res.writeHead(404).end();
    if (env.ROLE === "boat-worker"
      ? !/^[a-f0-9]{32}\./.test(host) || host.slice(33) !== env.CARBON_BOAT_PREVIEW_DOMAIN
      : host !== origin) return res.writeHead(421).end();
    req.headers.host = host;
    delete req.headers["x-carbon-host"];
    req.headersDistinct.host = [host];
    delete req.headersDistinct["x-carbon-host"];
    for (let i = req.rawHeaders.length - 2; i >= 0; i -= 2) {
      const key = req.rawHeaders[i].toLowerCase();
      if (key === "x-carbon-host") req.rawHeaders.splice(i, 2);
      if (key === "host") req.rawHeaders[i + 1] = host;
    }
    return handle(req, res);
  });
}

async function start() {
  process.umask(0o077);
  const build = readFileSync("/opt/carbon/carbon-build", "utf8");
  if (!/^[0-9a-f]{64}$/.test(build) || process.env.BUILD !== build) throw new Error("Stale image.");
  const env = settings(process.argv[2], process.env);
  const { INSTANCE, MAIL_TOKEN, BOAT_CREDENTIAL, BETA_MODE, BETA_EMAILS, BOAT_WINDOW } = process.env;
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, env, { PATH: "/usr/local/bin:/usr/bin:/bin" });
  if (BOAT_CREDENTIAL) {
    const home = mkdtempSync("/tmp/carbon-boat-");
    process.once("exit", () => rmSync(home, { recursive: true, force: true }));
    process.env.HOME = home;
    writeFileSync(`${home}/credential`, BOAT_CREDENTIAL, { mode: 0o600, flag: "wx" });
  }
  const { run } = await import("../../split.mjs");
  await run({
    boatWindow: BOAT_WINDOW,
    onBoatLimit: BOAT_WINDOW ? reportBoatLimit : undefined,
    betaMode: BETA_MODE,
    betaEmails: BETA_EMAILS,
    mail: MAIL_TOKEN ? sendmail(MAIL_TOKEN) : undefined,
    automationEvents: false,
    listen(server) {
      edge(server, env, INSTANCE, build);
      server.listen(8080, "0.0.0.0");
    },
  });
}

if (import.meta.main) start().catch(() => {
  console.error("Cannot start hosted role. Check container settings, role approval, database and service access.");
  process.exitCode = 1;
});
