import { API_CATALOG_LINK } from "@/lib/api-catalog";
import { DOCS_MCP_URL } from "@/lib/docs-mcp";
import { SITE } from "@/lib/links";

export const dynamic = "force-static";

const headers = {
  "Content-Type": 'application/linkset+json; profile="https://www.rfc-editor.org/info/rfc9727"',
  "Access-Control-Allow-Origin": "*",
  Link: API_CATALOG_LINK,
};

const serviceDescription = [{ href: `${SITE}/openapi.json`, type: "application/json" }];

export function GET() {
  return Response.json({
    linkset: [
      {
        anchor: `${SITE}/.well-known/search`,
        "service-desc": serviceDescription,
        "service-doc": [{ href: `${SITE}/api-reference.html#search`, type: "text/html" }],
        status: [{ href: `${SITE}/.well-known/search/status`, type: "application/json" }],
      },
      {
        anchor: DOCS_MCP_URL,
        "service-desc": serviceDescription,
        "service-doc": [{ href: `${SITE}/api-reference.html#docs-mcp`, type: "text/html" }],
        status: [{ href: `${DOCS_MCP_URL}/status`, type: "application/json" }],
      },
    ],
  }, { headers });
}

export function HEAD() {
  return new Response(null, { headers });
}
