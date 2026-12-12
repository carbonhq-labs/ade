#!/usr/bin/env node
// Stores the site's secrets on the carbon-web worker. Run once, and again when
// one changes; deploys keep them. Values come from the environment and go to
// wrangler on stdin, so none lands on a command line or in a file. Each group
// is stored whole or not at all, so one card can carry a single group:
//
//   carbon secret command --purpose "Store the site's Resend secrets on Cloudflare" \
//     --field RESEND_API_KEY --field RESEND_NEWSLETTER_SEGMENT_ID \
//     --field RESEND_WELCOME_TEMPLATE_ID -- node apps/web/scripts/cloudflare-secrets.mjs
//
//   carbon secret command --purpose "Store the roadmap vote store on Cloudflare" \
//     --field KV_REST_API_URL --field KV_REST_API_TOKEN -- node apps/web/scripts/cloudflare-secrets.mjs
//
//   carbon secret command --purpose "Store the showcase's secrets on Cloudflare" \
//     --field SHOWCASE_ADMIN_TOKEN --field SHOWCASE_BROWSER_TOKEN \
//     --field SHOWCASE_R2_ACCESS_KEY_ID --field SHOWCASE_R2_SECRET_ACCESS_KEY -- node apps/web/scripts/cloudflare-secrets.mjs

import { spawnSync } from "node:child_process";
import path from "node:path";

const GROUPS = {
  Resend: ["RESEND_API_KEY", "RESEND_NEWSLETTER_SEGMENT_ID", "RESEND_WELCOME_TEMPLATE_ID"],
  "Roadmap votes (Upstash)": ["KV_REST_API_URL", "KV_REST_API_TOKEN"],
  Showcase: ["SHOWCASE_ADMIN_TOKEN", "SHOWCASE_BROWSER_TOKEN", "SHOWCASE_R2_ACCESS_KEY_ID", "SHOWCASE_R2_SECRET_ACCESS_KEY"],
};

const names = [];
for (const [group, members] of Object.entries(GROUPS)) {
  const present = members.filter((name) => process.env[name]);
  if (present.length === 0) continue;
  if (present.length < members.length) {
    const missing = members.filter((name) => !process.env[name]);
    console.error(`${group} is incomplete. Missing from the environment: ${missing.join(", ")}`);
    process.exit(1);
  }
  names.push(...members);
}
if (names.length === 0) {
  console.error(`Nothing to store. Pass every secret of one group: ${Object.values(GROUPS).map((g) => g.join(", ")).join("; or ")}`);
  process.exit(1);
}

const web = path.resolve(import.meta.dirname, "..");
const result = spawnSync(path.join(web, "node_modules/.bin/wrangler"), ["secret", "bulk"], {
  cwd: web,
  input: JSON.stringify(Object.fromEntries(names.map((name) => [name, process.env[name]]))),
  stdio: ["pipe", "inherit", "inherit"],
});
process.exit(result.status ?? 1);
