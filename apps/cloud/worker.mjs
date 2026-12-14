import { createServer } from "node:http";
import { httpServerHandler } from "cloudflare:node";
import { env, waitUntil } from "cloudflare:workers";
import { preview } from "./preview.mjs";

const server = createServer(async (req, res) => {
  let app;
  try {
    app = await preview(env);
    await app.handle(req, res);
  } catch {
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: "Cloud preview unavailable." }));
  } finally {
    if (app) waitUntil(app.close());
  }
});
server.listen(8080);
export default httpServerHandler({ port: 8080 });
