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
    try {
      requireThat(req.method === "POST" && req.url === "/polar", "Unknown route.", 404);
      await app.billing.webhook((await read(req)).toString("utf8"), req.headers);
      res.writeHead(204).end();
    } catch (error) {
      res.writeHead(error instanceof Refusal ? error.status : 503).end();
    }
  });
  async function close() {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await stop();
    await app.close();
  }
  return { server, close };
}
