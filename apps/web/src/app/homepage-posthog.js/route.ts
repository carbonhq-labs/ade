import { readFileSync } from "node:fs";
import path from "node:path";

export const dynamic = "force-static";

export function GET() {
  const script = readFileSync(path.join(process.cwd(), "node_modules/posthog-js/dist/module.slim.js"), "utf8");
  return new Response(script, {
    headers: { "Content-Type": "text/javascript; charset=utf-8" },
  });
}
