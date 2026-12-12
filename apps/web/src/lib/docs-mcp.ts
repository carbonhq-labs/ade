import { SITE } from "@/lib/links";
import { fetchSelf } from "@/lib/self-fetch";

export const DOCS_MCP_URL = `${SITE}/mcp`;

export const DOCS_MCP_INFO = {
  name: "sh.carbonhq/docs",
  version: "1.0.0",
  title: "Carbon Docs",
  description: "Find and read the public Carbon documentation.",
  websiteUrl: `${SITE}/docs`,
};

export const DOCS_MCP_CAPABILITIES = { tools: { listChanged: false } };

export const MCP_SERVER_CARD_TYPE = "application/mcp-server-card+json";
export const MCP_DISCOVERY_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "public, max-age=300",
};

/// Read only published Carbon docs so MCP tools and readiness use the same source.
export async function readPublishedDocs(path: string, mediaType: string) {
  try {
    const response = await fetchSelf(`${SITE}${path}`, {
      headers: { Accept: mediaType },
      // Not "error": Cloudflare's fetch refuses it. A redirect is never ok, so it still reads as unavailable.
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok && response.headers.get("content-type")?.split(";")[0] === mediaType) {
      return await response.text();
    }
    await response.body?.cancel();
    if (response.status === 404) return null;
  } catch {
    return undefined;
  }
}
