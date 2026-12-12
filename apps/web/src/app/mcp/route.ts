import {
  type CallToolResult,
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  McpServer,
  originValidationResponse,
} from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import { DOCS_MCP_CAPABILITIES, DOCS_MCP_INFO, readPublishedDocs } from "@/lib/docs-mcp";
import { SITE } from "@/lib/links";

const docPath = z
  .string()
  .max(250)
  .regex(/^(?:https:\/\/carbonhq\.sh)?\/docs(?:\/(?:[a-z0-9][a-z0-9-]*\/)*[a-z0-9][a-z0-9-]*(?:\.md)?)?\/?$/)
  .transform((value) => value.replace(SITE, "").replace(/\/$/, ""));

function documentationResult(text: string, isError = false): CallToolResult {
  return { content: [{ type: "text", text }], isError };
}

const readOnly = { readOnlyHint: true, openWorldHint: false };

const handler = createMcpHandler(() => {
  const server = new McpServer(DOCS_MCP_INFO, { capabilities: DOCS_MCP_CAPABILITIES });

  server.registerTool("list_docs", {
    description: "List Carbon documentation pages with links and summaries.",
    inputSchema: z.object({}),
    annotations: readOnly,
  }, async () => {
    const index = await readPublishedDocs("/docs/llms.txt", "text/plain");
    if (!index) return documentationResult("The Carbon documentation index is unavailable.", true);
    return documentationResult(index);
  });

  server.registerTool("read_doc", {
    description: "Read a Carbon documentation page as Markdown. Use list_docs to find pages.",
    inputSchema: z.object({
      path: docPath.describe("A path such as /docs/settings/mcp or its full carbonhq.sh URL."),
    }),
    annotations: readOnly,
  }, async ({ path }) => {
    const source = path.replace(/\.md$/, "");
    const markdownPath = source === "/docs" ? "/docs/index.md" : `${source}.md`;
    const markdown = await readPublishedDocs(markdownPath, "text/markdown");
    if (markdown === null) return documentationResult(`No Carbon documentation page exists at ${source}.`, true);
    if (markdown === undefined) return documentationResult("The Carbon documentation page is unavailable.", true);
    return documentationResult(`Source: ${SITE}${source}\n\n${markdown}`);
  });

  return server;
}, { maxRequestBodySize: 64 * 1024 });

const allowedHosts = [new URL(SITE).hostname];
for (const host of [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL]) {
  if (host) allowedHosts.push(host);
}
if (!process.env.VERCEL) allowedHosts.push(...localhostAllowedHostnames());

function handleMcp(request: Request) {
  return hostHeaderValidationResponse(request, allowedHosts)
    ?? originValidationResponse(request, allowedHosts)
    ?? handler.fetch(request);
}

export { handleMcp as GET, handleMcp as POST, handleMcp as DELETE };
