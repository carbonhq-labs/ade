import { convert } from "markdown-for-agents";
import { estimateTokens } from "markdown-for-agents/tokens";
import type { NextRequest } from "next/server";
import { withAgentFrontMatter } from "@/lib/agent-discovery";
import { SITE } from "@/lib/links";
import { cloudflareSelf, fetchSelf } from "@/lib/self-fetch";

function acceptsMarkdown(accept: string) {
  return accept.split(",").some((range) => {
    const [type, ...parameters] = range.toLowerCase().split(";");
    if (type.trim() !== "text/markdown") return false;

    const quality = parameters.find((parameter) => /^\s*q\s*=/.test(parameter));
    const weight = quality === undefined ? 1 : Number(quality.split("=")[1]);
    return weight > 0 && weight <= 1;
  });
}

function pageUrl(request: NextRequest) {
  let origin = `http://127.0.0.1:${process.env.PORT || 3000}`;
  // Keep the HTML fetch on this app, including when a caller supplies a Host header.
  if (process.env.VERCEL && process.env.VERCEL_ENV !== "development") {
    const host = request.headers.get("host");
    const allowedHosts = [
      new URL(SITE).host,
      process.env.VERCEL_URL,
      process.env.VERCEL_BRANCH_URL,
      process.env.VERCEL_PROJECT_PRODUCTION_URL,
    ];
    if (!host || !allowedHosts.includes(host)) return;

    origin = `https://${host}`;
  }
  const url = new URL(origin);
  url.pathname = request.nextUrl.pathname;
  url.search = request.nextUrl.search;
  return url;
}

export async function proxy(request: NextRequest) {
  if (request.method !== "GET" && request.method !== "HEAD") return;
  if (!acceptsMarkdown(request.headers.get("accept") ?? "")) return;

  // The binding only ever reaches this worker, so the request's own URL is safe there.
  const url = cloudflareSelf() ? new URL(request.nextUrl.href) : pageUrl(request);
  if (!url) return;

  const headers = new Headers({ Accept: "text/html" });
  const cookie = request.headers.get("cookie");
  if (cookie) headers.set("cookie", cookie);

  try {
    const html = await fetchSelf(url, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    const contentType = html.headers.get("content-type")?.split(";")[0].trim();
    if (!html.ok || contentType !== "text/html") {
      await html.body?.cancel();
      return;
    }

    const { markdown } = convert(await html.text(), {
      baseUrl: url.href,
      extract: true,
    });
    const body = withAgentFrontMatter(markdown);

    // The converted body has different validators and may come from a protected preview.
    return new Response(request.method === "HEAD" ? null : body, {
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/markdown; charset=utf-8",
        Vary: "Accept",
        "X-Markdown-Tokens": String(estimateTokens(body).tokens),
      },
    });
  } catch {
    return;
  }
}

export const config = {
  matcher: [
    {
      source: "/((?!api(?:/|$)|ingest(?:/|$)|mcp(?:/|$)|_next(?:/|$)|\\.well-known(?:/|$)|.*\\.(?!html/?$)[^/]+/?$).*)",
      has: [{ type: "header", key: "accept", value: ".*[Mm][Aa][Rr][Kk][Dd][Oo][Ww][Nn].*" }],
    },
  ],
};
