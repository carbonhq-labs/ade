import { service, listen } from "./service.mjs";
import { secret } from "./store.mjs";
import { local } from "./local.mjs";
import { fixturePolar } from "./fixture-polar.mjs";

const port = Number(process.env.PORT ?? 4719);
const url = `http://127.0.0.1:${port}`;
const origins = ["http://localhost:1420", "http://127.0.0.1:1420", "tauri://localhost", "http://tauri.localhost"];
if (process.env.DESKTOP_ORIGIN) origins.push(process.env.DESKTOP_ORIGIN);
const app = await service({ url, origins, file: ":memory:", authSecret: secret(), polar: fixturePolar(url), driver: await local() });
await listen(app, port);
