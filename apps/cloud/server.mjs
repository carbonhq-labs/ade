import { service, listen } from "./service.mjs";
import { providers } from "./oauth.mjs";
import { sandbox } from "./billing.mjs";
import { boatDriver, availableFleet } from "./boat.mjs";
import { githubPublisher } from "./publicationGithub.mjs";
import { previews } from "./previews.mjs";

const env = process.env;
process.umask(0o077);
if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) throw new Error("Set BETTER_AUTH_SECRET.");
const port = Number(env.PORT ?? 4719);
const url = env.BETTER_AUTH_URL ?? `http://127.0.0.1:${port}`;
const origins = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];
if (env.DESKTOP_ORIGIN) origins.push(env.DESKTOP_ORIGIN);
const app = await service({
  url, origins, authSecret: env.BETTER_AUTH_SECRET, file: "cloud.sqlite", databaseUrl: env.DATABASE_URL,
  social: providers(env), polar: sandbox(env), driver: { ...boatDriver(), ...await availableFleet(), imageRevision: env.CARBON_BOAT_IMAGE_REVISION },
  publisher: githubPublisher(env), webhookSecret: env.GITHUB_WEBHOOK_SECRET,
  previewGateway: env.CARBON_PREVIEW_DOMAIN ? options => previews({ ...options, domain: env.CARBON_PREVIEW_DOMAIN }) : undefined,
});
app.previewServer?.listen(Number(env.CARBON_PREVIEW_PORT ?? 4720), "127.0.0.1");
await listen(app, port, env.HOST);
