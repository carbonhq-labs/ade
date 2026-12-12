// The docs' Cloudflare copy, read by carbonhq.sh's /docs rewrite when the site
// runs on Cloudflare. Files at their exact path are served before this runs;
// this answers the rest the way Vercel does, `/x` and `/x/` both from
// `x/index.html`. Cloudflare's own html_handling would redirect between the two
// instead, and through the rewrite that redirect sends readers to this worker's
// own hostname.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const candidates = pathname.endsWith("/")
      ? [`${pathname}index.html`]
      : [pathname, `${pathname}/index.html`];

    for (const path of candidates) {
      const response = await env.ASSETS.fetch(new URL(path, url), request);
      if (response.status !== 404) return response;
    }

    const notFound = await env.ASSETS.fetch(new URL("/404.html", url));
    return new Response(notFound.body, { status: 404, headers: notFound.headers });
  },
};
