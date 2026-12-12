import { readPublishedDocs } from "@/lib/docs-mcp";

const headers = { "Cache-Control": "no-store" };

export async function GET() {
  const index = await readPublishedDocs("/docs/llms.txt", "text/plain");
  if (!index) return Response.json({ status: "unavailable" }, { headers, status: 503 });
  return Response.json({ status: "ok" }, { headers });
}
