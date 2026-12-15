import { createServer } from "node:http";
import { once } from "node:events";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { requireThat } from "./plans.mjs";
import { secret, now } from "./store.mjs";

const destinations = {
  anthropic: ["https://api.anthropic.com", "/v1/messages", "/v1/messages/count_tokens"],
  openai: ["https://api.openai.com", "/v1/responses", "/v1/responses/compact"],
  xai: ["https://api.x.ai", "/v1/responses", "/v1/chat/completions"],
  mistral: ["https://api.mistral.ai", "/v1/chat/completions"],
  vercel: ["https://ai-gateway.vercel.sh", "/v1/chat/completions"],
};

export async function verifyProvider(provider, key, send = fetch) {
  const url = provider === "github" ? "https://api.github.com/user"
    : destinations[provider][0] + (provider === "vercel" ? "/v1/credits" : "/v1/models");
  const headers = provider === "anthropic"
    ? { "x-api-key": key, "anthropic-version": "2023-06-01" }
    : { authorization: "Bearer " + key, "user-agent": "Carbon" };
  const result = await send(url, { headers, redirect: "error", signal: AbortSignal.timeout(10000) });
  await result.body?.cancel();
  requireThat(result.ok, result.status === 401 || result.status === 403
    ? "The provider rejected this key. Check its permissions and try again."
    : "Couldn’t verify this connection. Try again later.");
}

// A teammate may request inference, but cannot refer to other data held in the owner's account.
function referencesAccountData(value) {
  if (!value || typeof value !== "object") return false;
  if (["item_reference", "file_search", "code_interpreter", "mcp", "container_reference"].includes(value.type)) return true;
  return Object.entries(value).some(([key, child]) =>
    (child != null && ["file_id", "vector_store_ids", "previous_response_id", "conversation", "container_id", "prompt_id", "assistant_id"].includes(key))
    || referencesAccountData(child));
}

export async function proxy(credential, deadline, forward = fetch, provider = "anthropic", clone, token = secret(), review = false) {
  const [origin, ...paths] = provider === null ? [] : destinations[provider];
  if (clone) requireThat(/^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i.test(clone.repo), "Invalid GitHub repository.");
  requireThat(typeof token === "string" && /^[\w-]+$/.test(token) && Number.isSafeInteger(deadline), "Invalid machine gateway.");
  const probe = secret();
  let requests = 0;
  let active = 0;
  const server = createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    const git = clone && ((req.method === "GET" && req.url === "/repo.git/info/refs?service=git-upload-pack") ||
      (req.method === "POST" && req.url === "/repo.git/git-upload-pack"));
    const authenticated = git ? req.headers.authorization === "Bearer " + (clone.token ?? token) :
      req.headers.authorization === "Bearer " + token ||
      (provider === "anthropic" && req.headers["x-api-key"] === token);
    if (now() >= deadline || !authenticated) return res.writeHead(403).end();
    if (req.method === "GET" && req.url === "/health") return res.writeHead(200).end(probe);
    if (!git && (req.method !== "POST" || !paths.includes(path))) return res.writeHead(403).end();
    if (active >= 8 || ++requests > 600) return res.writeHead(429).end();
    active++;
    const abort = new AbortController();
    res.once("close", () => abort.abort());
    try {
      let size = 0;
      const parts = [];
      for await (const part of req) {
        size += part.length;
        if (size > 16 * 1024 * 1024) return res.writeHead(413).end();
        parts.push(part);
      }
      let body = req.method === "POST" ? Buffer.concat(parts) : undefined;
      let url = origin + path;
      const headers = {};
      if (git) {
        if (!clone || now() >= deadline) return res.writeHead(403).end();
        url = "https://github.com/" + clone.repo + ".git" + req.url.slice("/repo.git".length);
        const key = await clone.credential(clone.repo);
        if (!clone || now() >= deadline || abort.signal.aborted) return res.writeHead(403).end();
        if (key) headers.authorization = "Basic " + Buffer.from("x-access-token:" + key).toString("base64");
        if (body) headers["content-type"] = "application/x-git-upload-pack-request";
      } else {
        let payload;
        try { payload = JSON.parse(body); }
        catch { return res.writeHead(400).end(); }
        const model = payload?.model;
        if (review && model) {
          for (const field of ["tools", "tool_choice", "parallel_tool_calls", "functions", "function_call", "mcp_servers", "tool_resources"]) {
            delete payload[field];
          }
          body = Buffer.from(JSON.stringify(payload));
        }
        if (payload?.background || payload?.prompt?.id || referencesAccountData(payload)) return res.writeHead(403).end();
        if (path === "/v1/responses") body = Buffer.from(JSON.stringify({ ...payload, store: false }));
        if (typeof model !== "string" || !/^[a-zA-Z0-9._:/-]{1,140}$/.test(model)) return res.writeHead(400).end();
        const key = await credential();
        if (!key || now() >= deadline) return res.writeHead(403).end();
        headers["content-type"] = "application/json";
        if (provider === "anthropic") {
          if (!/^claude-(haiku|sonnet|opus)-[a-z0-9.-]+$/.test(model)) return res.writeHead(400).end();
          headers["anthropic-version"] = "2023-06-01";
          headers["x-api-key"] = key;
          if (req.headers["anthropic-beta"]) headers["anthropic-beta"] = req.headers["anthropic-beta"];
        } else headers.authorization = "Bearer " + key;
      }
      const answer = await forward(url, { method: req.method, headers, body, redirect: "error", signal: abort.signal });
      if (!answer.ok) return res.writeHead(answer.status).end("Provider request failed.");
      res.writeHead(200, { "Content-Type": answer.headers.get("content-type") ?? "application/json" });
      await pipeline(Readable.fromWeb(answer.body), res);
    } catch {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    } finally { active--; }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { token, probe, port: server.address().port, finishClone() { clone = null; },
    renew(until) {
      requireThat(Number.isSafeInteger(until), "Invalid machine deadline.");
      if (until > deadline) requests = 0;
      deadline = until;
    },
    close() { clone = null; server.close(); server.closeAllConnections(); } };
}
