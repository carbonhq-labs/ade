import { searchSite } from "@/lib/site-search";

const headers = {
  "Content-Type": "text/markdown; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
};

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams.get("q")?.trim();
  if (!query || query.length > 500) {
    return new Response("Provide a non-empty q parameter up to 500 characters.\n", {
      status: 400,
      headers,
    });
  }

  try {
    return new Response(await searchSite(query), { headers });
  } catch {
    return new Response("Search is temporarily unavailable. Try again shortly.\n", {
      status: 503,
      headers: { ...headers, "Retry-After": "60" },
    });
  }
}
