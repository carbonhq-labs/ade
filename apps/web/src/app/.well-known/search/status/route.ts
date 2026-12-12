import { searchSite } from "@/lib/site-search";

const headers = { "Cache-Control": "no-store" };

export async function GET() {
  try {
    await searchSite("Carbon");
    return Response.json({ status: "ok" }, { headers });
  } catch {
    return Response.json({ status: "unavailable" }, { headers, status: 503 });
  }
}
