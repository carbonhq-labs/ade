import path from "node:path";
import type { NextConfig } from "next";
import { API_CATALOG_LINK } from "./src/lib/api-catalog";
import { DOCS_ORIGIN } from "./src/lib/docs-origin";

if (!DOCS_ORIGIN) console.warn("DOCS_ORIGIN is unset: /docs will 404 on this build.");

const config: NextConfig = {
  reactStrictMode: true,
  experimental: { agentUpgrade: "security" },
  // In a workspace, Next traces from whichever lockfile it finds first and
  // guesses wrong; the desktop app's own tree is not this site's root.
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  // Files read at request time are bundled, never read from disk: the
  // Cloudflare copy of the site has no filesystem.
  turbopack: {
    rules: {
      "*.md": { condition: { query: "?raw" }, type: "text" },
      "*.txt": { condition: { query: "?raw" }, type: "text" },
    },
  },
  async headers() {
    const links = ['</llms.txt>; rel="describedby"', API_CATALOG_LINK, '</.well-known/ard.json>; rel="ard"'];
    if (DOCS_ORIGIN) links.push('</docs/llms.txt>; rel="describedby"');

    return [
      {
        source: "/",
        headers: [{ key: "Link", value: links.join(", ") }],
      },
      {
        source: "/.well-known/:file(ard|ai-catalog).json",
        headers: [
          { key: "Content-Type", value: "application/json" },
          { key: "Access-Control-Allow-Origin", value: "*" },
        ],
      },
      {
        source: "/((?!api(?:/|$)|ingest(?:/|$)|_next(?:/|$)|.*\\.(?!html/?$)[^/]+/?$).*)",
        headers: [{ key: "Vary", value: "Accept" }],
      },
    ];
  },
  // PostHog's ingest, served from our own origin so a content blocker sees a
  // first-party request. `api_host: "/ingest"` in `instrumentation-client.ts`
  // is the other half; change one and the other stops working silently.
  //
  // Two rules, not one: the SDK fetches its own assets from a *different* host
  // to the one it posts events to, so a single catch-all leaves the script
  // 404ing and nothing is measured at all.
  //
  // US cloud is written out rather than read from an env var, unlike the
  // desktop's `POSTHOG_HOST` — a rewrite is static config, and a region move
  // is two strings here and a redeploy either way.
  async rewrites() {
    // Rewrites onto public/ files run before the filesystem check: on
    // Cloudflare that is the only phase where a rewritten path can find its
    // file, and each target must also be in wrangler.jsonc's run_worker_first.
    const beforeFiles = [
      // The ARD manifest's legacy name, which older consumers still read.
      { source: "/.well-known/ai-catalog.json", destination: "/.well-known/ard.json" },
      { source: "/figma-style", destination: "/design-proposals/carbon-for-designers/figma-style.html" },
    ];
    const afterFiles = [
      {
        source: "/ingest/static/:path*",
        destination: "https://us-assets.i.posthog.com/static/:path*",
      },
      { source: "/ingest/:path*", destination: "https://us.i.posthog.com/:path*" },
      ...(DOCS_ORIGIN
        ? [
            // No trailing slash: `blume dev` redirects `/docs/` to `/docs`,
            // which comes back here and loops.
            { source: "/docs", destination: DOCS_ORIGIN },
            { source: "/docs/:path*", destination: `${DOCS_ORIGIN}/:path*` },
          ]
        : []),
    ];
    return { beforeFiles, afterFiles, fallback: [] };
  },
  async redirects() {
    return [
      { source: "/apple-style", destination: "/", permanent: true },
      { source: "/design-proposals/carbon-for-designers/apple-style.html", destination: "/", permanent: true },
      { source: "/design-workspace/:path*", destination: "/", permanent: true },
      { source: "/server", destination: "/docs/server", permanent: true },
      { source: "/prensentation", destination: "/presentation", permanent: true },
      { source: "/docs/settings/appearance", destination: "/docs/settings/personalization", permanent: true },
    ];
  },
  // Required by the rewrite above: PostHog's API cares about the trailing
  // slash, and Next's own redirect would strip it before the proxy saw it.
  skipTrailingSlashRedirect: true,
};

export default config;
