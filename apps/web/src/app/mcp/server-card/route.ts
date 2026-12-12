import { DOCS_MCP_INFO, DOCS_MCP_URL, MCP_DISCOVERY_HEADERS, MCP_SERVER_CARD_TYPE } from "@/lib/docs-mcp";

export const dynamic = "force-static";

export function GET() {
  return Response.json({
    $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
    ...DOCS_MCP_INFO,
    remotes: [{ type: "streamable-http", url: DOCS_MCP_URL }],
  }, { headers: { ...MCP_DISCOVERY_HEADERS, "Content-Type": MCP_SERVER_CARD_TYPE } });
}
