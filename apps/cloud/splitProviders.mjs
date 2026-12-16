import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { isAbsolute } from "node:path";
import { deployment } from "./splitDeployment.mjs";
import { read } from "./service.mjs";
import { Refusal, requireThat } from "./plans.mjs";

export function verificationMail(binary) {
  requireThat(isAbsolute(binary), "Use an absolute path for the local mail transport.", 503);
  return ({ email, code }) => new Promise((resolve, reject) => {
    const child = spawn(binary, ["-i", "-t"], {
      env: { PATH: "/usr/bin:/bin" }, stdio: ["pipe", "ignore", "ignore"], timeout: 15000, killSignal: "SIGKILL",
    });
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", status => status === 0 ? resolve() : reject(new Error("Mail submission failed.")));
    child.stdin.end(`To: ${email}\nSubject: Verify your Carbon email\n\n` +
      `Enter this code in Carbon within 10 minutes:\n\n${code}\n\nIf you did not request it, ignore this email.\n`);
  });
}

export async function billingService(config) {
  requireThat(config.role === "billing", "Use the dedicated billing login.", 503);
  const app = await deployment(config);
  const stop = app.billing.startRefresh();
  const server = createServer(async (req, res) => {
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
      await app.billing.webhook((await read(req)).toString("utf8"), req.headers);
      res.writeHead(204).end();
    } catch (error) {
      res.writeHead(error instanceof Refusal ? error.status : 503, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(req.method === "GET" ? "This billing link is unavailable. Return to Carbon and open a new link." : "");
    }
  });
  async function close() {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await stop();
    await app.close();
  }
  return { server, close };
}
