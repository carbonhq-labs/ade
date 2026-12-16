import { isUtf8 } from "node:buffer";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { isAbsolute } from "node:path";
import { DuplicateDelivery } from "./splitBilling.mjs";
import { deployment } from "./splitDeployment.mjs";
import { read } from "./service.mjs";
import { Refusal, requireThat } from "./plans.mjs";

const verificationText = code =>
  `Enter this code in Carbon within 10 minutes:\n\n${code}\n\nIf you did not request it, ignore this email.\n`;

export function resendVerification(key, recipients, send = fetch) {
  requireThat(/^re_[\w-]{20,}$/.test(key) && recipients?.length === 2, "Check the staging mail settings.", 503);
  return async ({ email, code }) => {
    requireThat(recipients.includes(email), "Mail recipient not invited.", 403);
    const response = await send("https://api.resend.com/emails", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "Carbon <signin@carbonhq.sh>", to: [email],
        subject: "Verify your Carbon staging email", text: verificationText(code) }),
    });
    const result = await response.json();
    requireThat(response.ok && typeof result?.id === "string" && result.id.trim(), "Mail submission failed.", 503);
  };
}

export function verificationMail(binary) {
  requireThat(isAbsolute(binary), "Use an absolute path for the local mail transport.", 503);
  return ({ email, code }) => new Promise((resolve, reject) => {
    const child = spawn(binary, ["-i", "-t"], {
      env: { PATH: "/usr/bin:/bin" }, stdio: ["pipe", "ignore", "ignore"], timeout: 15000, killSignal: "SIGKILL",
    });
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", status => status === 0 ? resolve() : reject(new Error("Mail submission failed.")));
    child.stdin.end(`To: ${email}\nSubject: Verify your Carbon email\n\n` + verificationText(code));
  });
}

export function billingServer(config, app) {
  return createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    try {
      const handoff = /^\/handoff\/([\w-]{43})$/.exec(req.url);
      if (app.checkout && req.method === "GET" && handoff) {
        const location = await app.checkout.redeem(handoff[1]);
        return res.writeHead(303, { Location: location }).end();
      }
      if (config.profile !== "boat" && config.polar.demo && req.url.startsWith("/fixture/")) {
        return await config.polar.demo(req, res, app.billing.webhook);
      }
      requireThat(req.method === "POST" && req.url === "/polar", "Unknown route.", 404);
      const body = await read(req);
      requireThat(isUtf8(body), "Invalid Polar delivery.");
      await app.billing.webhook(body.toString("utf8"), req.headers);
      res.writeHead(204).end();
    } catch (error) {
      if (config.profile === "boat" && config.delivery === true && error instanceof DuplicateDelivery && error.committed) {
        return res.writeHead(204).end();
      }
      res.writeHead(error instanceof Refusal ? error.status : 503, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(req.method === "GET" ? "This billing link is unavailable. Return to Carbon and open a new link." : "");
    }
  });
}

export async function billingService(config) {
  requireThat(config.role === "billing", "Use the dedicated billing login.", 503);
  const app = await deployment(config);
  const stop = app.billing.startRefresh();
  const server = billingServer(config, app);
  async function close() {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await stop();
    await app.close();
  }
  return { server, close };
}
