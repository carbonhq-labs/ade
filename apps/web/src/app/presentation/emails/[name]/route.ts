import { readFileSync } from "node:fs";
import path from "node:path";

// Read during the build, never per request: the Cloudflare copy has no filesystem.
export const dynamic = "force-static";
export const dynamicParams = false;

const files = {
  welcome: "carbon-welcome-approved.html",
  "newsletter-dark": "carbon-newsletter-dark.html",
  "newsletter-light": "carbon-newsletter-light.html",
} as const;

export function generateStaticParams() {
  return Object.keys(files).map((name) => ({ name }));
}

/// The emails as Resend sends them, with its `{{{…}}}` merge tags pointed
/// nowhere so a click in the preview stays put.
export async function GET(_: Request, { params }: { params: Promise<{ name: string }> }) {
  const { name } = await params;
  const html = readFileSync(path.join(process.cwd(), "emails/generated", files[name as keyof typeof files]), "utf8");
  return new Response(html.replace(/\{\{\{\w+\}\}\}/g, "#"), {
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}
