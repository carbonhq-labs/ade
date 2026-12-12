/// Architecture must be chosen by the reader rather than guessed from the browser.
export async function GET(request: Request) {
  return new Response(null, { status: 307, headers: { Location: new URL("/download", request.url).href, "Cache-Control": "no-store" } });
}
