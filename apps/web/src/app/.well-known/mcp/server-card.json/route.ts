import { DOCS_MCP_CAPABILITIES, DOCS_MCP_INFO, DOCS_MCP_URL, MCP_DISCOVERY_HEADERS } from "@/lib/docs-mcp";

export const dynamic = "force-static";

export function GET() {
  const { name, version } = DOCS_MCP_INFO;
  return Response.json({
    serverInfo: { name, version },
    transport: { type: "streamable-http", endpoint: DOCS_MCP_URL },
    capabilities: DOCS_MCP_CAPABILITIES,
  }, { headers: MCP_DISCOVERY_HEADERS });
}
