import { getCloudflareContext } from "@opennextjs/cloudflare";

/// This worker, when the site runs on Cloudflare; undefined on Vercel.
export function cloudflareSelf() {
  try {
    return getCloudflareContext().env.WORKER_SELF_REFERENCE;
  } catch {
    return undefined;
  }
}

/// Fetches one of this site's own pages. A Cloudflare worker cannot fetch its
/// own hostname, so there the request goes through the self-reference binding.
export function fetchSelf(url: URL | string, init?: RequestInit): Promise<Response> {
  const self = cloudflareSelf();
  return self ? self.fetch.bind(self)(url, init) : fetch(url, init);
}
