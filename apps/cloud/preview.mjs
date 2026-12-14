import { service } from "./service.mjs";
import { previewBilling } from "./fixture-polar.mjs";

export function preview(env, stateless = true) {
  if (!env.DATABASE_URL || !env.BETTER_AUTH_URL || !(env.BETTER_AUTH_SECRET?.length >= 32) || !(env.PREVIEW_CODE?.length >= 16)) {
    throw new Error("Missing test backend settings.");
  }
  const url = new URL(env.BETTER_AUTH_URL).origin;
  return service({
    url, stateless, databaseUrl: env.DATABASE_URL, authSecret: env.BETTER_AUTH_SECRET,
    origins: ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", env.DESKTOP_ORIGIN].filter(Boolean),
    driver: { disabled: true }, previewCode: env.PREVIEW_CODE,
    polar: store => previewBilling(store, url),
  });
}
