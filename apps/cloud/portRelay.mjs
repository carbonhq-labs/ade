import { once } from "node:events";
import { request } from "node:http";
import { createConnection } from "node:net";
import { finished } from "node:stream/promises";
import { setTimeout as wait } from "node:timers/promises";
import { Refusal, requireThat } from "./plans.mjs";

const loopback = "127.0.0.1";
const maxUpload = 1024 * 1024;
const unavailable = () => new Refusal(502, "Couldn’t reach the preview server.");
const alive = child => child && child.exitCode === null && !child.signalCode && !child.killed;
const validPort = port => Number.isInteger(port) && port > 0 && port <= 65535;

export function portRelay(openTunnel, availablePort) {
  const tunnels = new Map();
  function stop(entry) {
    if (tunnels.get(entry.key) !== entry) return;
    tunnels.delete(entry.key);
    clearTimeout(entry.timer);
    entry.controller.abort();
    if (entry.child?.exitCode === null && !entry.child.signalCode) entry.child.kill("SIGKILL");
  }
  function disconnect(id) {
    for (const entry of tunnels.values()) if (id === undefined || id === entry.id) stop(entry);
  }
  async function open(entry, remote) {
    const { signal } = entry.controller;
    const port = await availablePort();
    signal.throwIfAborted();
    if (!validPort(port) || [...tunnels.values()].some(t => t.local === port)) throw unavailable();
    entry.local = port;
    const child = await openTunnel(entry.vm, remote, port);
    child.once?.("error", () => stop(entry));
    child.once?.("exit", () => stop(entry));
    if (signal.aborted) {
      if (alive(child)) child.kill("SIGKILL");
      throw unavailable();
    }
    entry.child = child;
    while (alive(child) && !signal.aborted) {
      const socket = createConnection({ host: loopback, port, signal });
      try {
        await once(socket, "connect");
        return port;
      } catch {
        await wait(100, undefined, { signal });
      } finally { socket.destroy(); }
    }
    throw unavailable();
  }
  async function port(m, remote) {
    requireThat(/^bx_\w+$/.test(m.provider), "Resume this machine first.", 503);
    requireThat(validPort(remote) && ![7317, 7412].includes(remote), "Invalid preview port.");
    const key = `${m.id}:${remote}`;
    let entry = tunnels.get(key);
    if (entry && (entry.vm !== m.provider || (entry.child && !alive(entry.child)))) {
      stop(entry);
      entry = null;
    }
    if (!entry) {
      requireThat(tunnels.size < 128 && [...tunnels.values()].filter(t => t.id === m.id).length < 8,
        "Too many open previews. Try again shortly.", 503);
      entry = { key, id: m.id, vm: m.provider, controller: new AbortController() };
      tunnels.set(key, entry);
      entry.timer = setTimeout(() => stop(entry), 5000);
      const stopped = once(entry.controller.signal, "abort").then(() => { throw unavailable(); });
      entry.ready = Promise.race([open(entry, remote), stopped]).catch(() => {
        stop(entry);
        throw unavailable();
      });
    }
    const local = await entry.ready;
    if (entry.controller.signal.aborted || !alive(entry.child)) {
      stop(entry);
      throw unavailable();
    }
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => stop(entry), 60_000).unref();
    return local;
  }
  return { port, disconnect };
}

function select(headers, names) {
  const hop = headers.connection?.toLowerCase().split(",").map(s => s.trim()) ?? [];
  return Object.fromEntries(names.filter(name => headers[name] && !hop.includes(name)).map(name => [name, headers[name]]));
}

async function read(message, limit, status) {
  const chunks = [];
  let size = 0;
  requireThat(Number(message.headers["content-length"] ?? 0) <= limit, "Preview payload too large.", status);
  for await (const chunk of message.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    requireThat(size <= limit, "Preview payload too large.", status);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function location(req, value) {
  try {
    const base = new URL("https://" + req.headers.host + req.url);
    const target = new URL(value, base);
    if (target.origin === base.origin && !target.username && !target.password && !target.pathname.startsWith("//")) {
      return target.pathname + target.search + target.hash;
    }
  } catch {}
  throw new Refusal(502, "The preview redirected outside its address.");
}

async function exchange(req, port, signal, authorize) {
  const { method, url: path } = req;
  const headers = select(req.headers, ["accept", "accept-language", "content-type", "range"]);
  headers["accept-encoding"] = "identity";
  const upload = await read(req, maxUpload, 413);
  if (method === "HEAD" || method === "GET") requireThat(!upload.length, "Unexpected preview request body.");
  else requireThat(await authorize() !== false, "Preview access denied.", 403);
  signal.throwIfAborted();
  headers["content-length"] = upload.length;
  const { promise, resolve, reject } = Promise.withResolvers();
  const out = request({ host: loopback, port, method, path, headers, signal, agent: false }, resolve);
  out.on("error", reject);
  out.once("upgrade", (_, socket) => { socket.destroy(); reject(unavailable()); });
  out.end(upload);
  const response = await promise;
  const status = response.statusCode;
  const encoding = response.headers["content-encoding"]?.toLowerCase();
  requireThat(status >= 200 && status < 600 && (!encoding || encoding === "identity"), "Invalid preview response.", 502);
  const fields = select(response.headers, ["content-type", "content-language", "content-range", "accept-ranges", "location"]);
  if (fields.location) fields.location = location(req, fields.location);
  const body = await read(response, 8 * 1024 * 1024, 502);
  if (method !== "HEAD" && status !== 204 && status !== 304) fields["content-length"] = body.length;
  return { status, fields, body };
}

let active = 0;
export async function relay(req, res, localPort, authorize) {
  if (res.destroyed) return;
  requireThat(validPort(localPort), "Preview unavailable.", 503);
  requireThat(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(req.method), "Unsupported preview method.", 405);
  requireThat(/^\/(?!\/)[!-~]*$/.test(req.url) && !req.url.includes("\\"), "Invalid preview address.");
  requireThat(req.headers["service-worker"] === undefined && req.headers["sec-fetch-dest"]?.toLowerCase() !== "serviceworker",
    "Service workers aren’t available in previews.", 403);
  requireThat(!req.headers["content-encoding"] && (!req.headers["transfer-encoding"] ||
    req.headers["transfer-encoding"].toLowerCase() === "chunked"), "Unsupported preview encoding.", 415);
  requireThat(active < 16, "Preview service is busy. Try again shortly.", 503);
  active++;
  const controller = new AbortController();
  const abort = () => controller.abort();
  res.once("close", abort);
  const timer = setTimeout(() => {
    abort();
    if (res.headersSent) res.destroy();
  }, 15_000);
  const stopped = once(controller.signal, "abort").then(() => { throw unavailable(); });
  try {
    const { status, fields, body } = await Promise.race([exchange(req, localPort, controller.signal, authorize), stopped]);
    const allowed = await Promise.race([authorize(), stopped]);
    requireThat(allowed !== false, "Preview access denied.", 403);
    res.writeHead(status, {
      ...fields,
      "cache-control": "no-store",
      "content-security-policy": "worker-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-resource-policy": "same-origin",
      "referrer-policy": res.getHeader("Referrer-Policy") ?? "no-referrer",
      "x-content-type-options": "nosniff",
    }).end(body);
    await finished(res, { cleanup: true });
  } catch (error) {
    if (res.headersSent || res.destroyed) return;
    if (!req.complete) {
      res.shouldKeepAlive = false;
      if (error.status === 413 && Number(req.headers["content-length"]) <= 2 * maxUpload) {
        req.resume();
        await finished(req, { cleanup: true, signal: AbortSignal.timeout(100) }).catch(() => {});
      }
    }
    throw error instanceof Refusal ? error : unavailable();
  } finally {
    clearTimeout(timer);
    res.off("close", abort);
    abort();
    active--;
  }
}
