import { defineCloudflareConfig } from "@opennextjs/cloudflare";
import staticAssetsIncrementalCache from "@opennextjs/cloudflare/overrides/incremental-cache/static-assets-incremental-cache";

// The Cloudflare copy is a failover, so pages are served as built: no R2 bucket
// to pay for, and the time-based refreshes Vercel runs (the download link, the
// nav's GitHub figures) hold their build-time values until the next deploy.
export default defineCloudflareConfig({
  incrementalCache: staticAssetsIncrementalCache,
  enableCacheInterception: true,
});
