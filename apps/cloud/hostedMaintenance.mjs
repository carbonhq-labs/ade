import { plans, requireThat } from "./plans.mjs";

export function maintenanceConfig(env, role, extra, message) {
  const products = plans.map(p => `BOAT_${p.id.toUpperCase()}_PRODUCT`);
  const allowed = new Set([
    "SPLIT_PROFILE", "SPLIT_NAME", "SPLIT_DATABASE_URL", "SPLIT_URL", "BOAT_PROOF_PUBLIC_KEY",
    "BOAT_POLAR_ORGANIZATION", "BOAT_WORKFLOWS", "BOAT_DELIVERY", "BOAT_PREVIEW_DOMAIN",
    "DISPATCH_SECRET", "IDENTITY_SECRET", ...products, ...extra,
  ].map(name => "CARBON_" + name));
  for (const name of Object.keys(env)) {
    requireThat(!env[name] || allowed.has(name) ||
      !/^(CARBON_|BOAT_|POLAR_|GITHUB_|GH_|RESEND_|ANTHROPIC_|BETTER_AUTH_|HOG_|POSTHOG_|DATABASE_URL$|PGOPTIONS$|PREVIEW_CODE$|DESKTOP_ORIGIN$)/.test(name),
    message);
  }
  const db = new URL(env.CARBON_SPLIT_DATABASE_URL);
  requireThat(["postgres:", "postgresql:"].includes(db.protocol) && /^\/[a-zA-Z0-9_-]+$/.test(db.pathname) &&
    db.pathname !== "/postgres" && !db.hash && !(db.username && db.searchParams.has("user")) &&
    (db.hostname ? !db.searchParams.has("host") && db.searchParams.get("sslmode") === "verify-full" :
      db.searchParams.get("host")?.startsWith("/")) &&
    [...db.searchParams.keys()].every(k => ["host", "user", "sslmode", "sslrootcert"].includes(k) &&
      db.searchParams.getAll(k).length === 1), "Use a dedicated Postgres socket or direct TLS connection.");
  return {
    role, profile: env.CARBON_SPLIT_PROFILE, deployment: env.CARBON_SPLIT_NAME,
    databaseUrl: env.CARBON_SPLIT_DATABASE_URL, url: env.CARBON_SPLIT_URL,
    proofKeys: { publicKey: env.CARBON_BOAT_PROOF_PUBLIC_KEY }, organizationId: env.CARBON_BOAT_POLAR_ORGANIZATION,
    delivery: env.CARBON_BOAT_DELIVERY === "1", previewDomain: env.CARBON_BOAT_PREVIEW_DOMAIN,
    polar: { products: products.map(key => env[`CARBON_${key}`]) },
    dispatchSecret: env.CARBON_DISPATCH_SECRET, identitySecret: env.CARBON_IDENTITY_SECRET,
  };
}
