import { service, listen } from "./service.mjs";
import { providers } from "./oauth.mjs";
import { sandbox } from "./billing.mjs";
import { boatDriver, availableSizes } from "./boat.mjs";
import { githubPublisher } from "./publicationGithub.mjs";

const env = process.env;
process.umask(0o077);
if (!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length < 32) throw new Error("Set BETTER_AUTH_SECRET.");
const port = Number(env.PORT ?? 4719);
const url = env.BETTER_AUTH_URL ?? `http://127.0.0.1:${port}`;
const origins = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"];
if (env.DESKTOP_ORIGIN) origins.push(env.DESKTOP_ORIGIN);
const app = await service({
  url, origins, authSecret: env.BETTER_AUTH_SECRET, file: "cloud.sqlite", databaseUrl: env.DATABASE_URL,
  social: providers(env), polar: sandbox(env), driver: { ...boatDriver(), sizes: await availableSizes(), imageRevision: env.CARBON_BOAT_IMAGE_REVISION },
  publisher: githubPublisher(env), webhookSecret: env.GITHUB_WEBHOOK_SECRET,
});
await listen(app, port, env.HOST);
