import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createServer, request } from "node:http";
import { createServer as tcpServer } from "node:net";
import { finished } from "node:stream/promises";
import test from "node:test";
import { Refusal } from "./plans.mjs";
import { portRelay, relay } from "./portRelay.mjs";

const host = "127.0.0.1";
async function listen(t, handler) {
  const server = createServer(handler).listen(0, host);
  await once(server, "listening");
  t.after(() => { server.close(); server.closeAllConnections(); });
  return server.address().port;
}

async function preview(t, handler, authorize = async () => {}) {
  const local = await listen(t, handler);
  const port = await listen(t, async (req, res) => {
    try { await relay(req, res, local, authorize); }
    catch (error) {
      assert(error instanceof Refusal);
      if (error.status === 413 && req.headers.connection === "close") {
        req.resume();
        await finished(req);
      }
      res.writeHead(error.status).end(error.message);
    }
  });
  return (path, { method, headers, body } = {}) => new Promise((resolve, reject) => {
    const req = request({ host, port, path, method, headers, agent: false }, async res => {
      const chunks = [];
      for await (const chunk of res) chunks.push(chunk);
      resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() });
    });
    req.on("error", reject);
    req.end(body);
  });
}

test("only app data crosses the relay, with fresh framing on each hop", async t => {
  const get = await preview(t, async (req, res) => {
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/api?x=%20");
    assert.equal(req.headers.host, host + ":" + req.socket.localPort);
    assert.equal(req.headers["content-length"], "5");
    assert.equal(req.headers["content-type"], "text/plain");
    assert.equal(req.headers.accept, "text/html");
    assert.equal(req.headers["accept-encoding"], "identity");
    for (const name of ["cookie", "authorization", "proxy-authorization", "origin", "referer", "x-forwarded-for",
      "x-carbon-preview", "x-api-key", "accept-language", "transfer-encoding", "trailer"]) assert(!req.headers[name]);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), "hello");
    res.writeHead(201, {
      "content-type": "text/html", "content-language": "fr", connection: "close, Content-Language",
      "set-cookie": "test=bad", "access-control-allow-origin": "*", "service-worker-allowed": "/",
      "www-authenticate": "Basic", "cache-control": "public", refresh: "0;url=https://elsewhere.invalid",
      "content-security-policy": "worker-src *", "x-private": "hidden", "clear-site-data": "*",
    }).end("world");
  });
  const result = await get("/api?x=%20", {
    method: "POST", body: "hello",
    headers: {
      host: "example.invalid", connection: "close, Accept-Language", "accept-language": "en",
      "content-type": "text/plain", accept: "text/html", "accept-encoding": "br", "transfer-encoding": "chunked", cookie: "test=data",
      authorization: "Bearer test", "proxy-authorization": "Basic test", origin: "https://example.invalid",
      referer: "https://example.invalid/private", "x-forwarded-for": "10.0.0.1", "x-carbon-preview": "test", "x-api-key": "test",
    },
  });
  assert.equal(result.status, 201);
  assert.equal(result.body, "world");
  assert.equal(result.headers["content-type"], "text/html");
  assert.equal(result.headers["content-length"], "5");
  assert.equal(result.headers["cache-control"], "no-store");
  assert.equal(result.headers["referrer-policy"], "no-referrer");
  assert.match(result.headers["content-security-policy"], /worker-src 'none'/);
  for (const name of ["content-language", "set-cookie", "access-control-allow-origin", "service-worker-allowed",
    "www-authenticate", "refresh", "x-private", "clear-site-data"]) assert(!result.headers[name]);
});

test("HEAD works, redirects stay on the preview and service workers never reach the app", async t => {
  const targets = ["../safe?a=b", "https://preview.invalid/path", "//other.invalid", "/\\other.invalid",
    "/data/..//other.invalid", "https://preview.invalid@elsewhere.invalid/", "javascript:alert(1)"];
  let calls = 0;
  const get = await preview(t, (req, res) => {
    calls++;
    if (req.method === "HEAD") return res.end("hello");
    res.writeHead(302, { location: targets[req.url.at(-1)] }).end("redirect");
  });
  assert.equal((await get("/", { method: "HEAD" })).status, 200);
  const headers = { host: "preview.invalid" };
  assert.equal((await get("/dir/0", { headers })).headers.location, "/safe?a=b");
  assert.equal((await get("/dir/1", { headers })).headers.location, "/path");
  for (let i = 2; i < targets.length; i++) assert.equal((await get("/dir/" + i, { headers })).status, 502);
  const before = calls;
  assert.equal((await get("/sw.js", { headers: { "service-worker": "script" } })).status, 403);
  assert.equal((await get("/sw.js", { headers: { "sec-fetch-dest": "serviceworker" } })).status, 403);
  assert.equal((await get("//elsewhere.invalid")).status, 400);
  assert.equal((await get("/", { method: "TRACE" })).status, 405);
  assert.equal(calls, before);
});

test("revocation during a response withholds both headers and the unfinished body", async t => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let allowed = true;
  let checks = 0;
  const get = await preview(t, async (_, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.write("private");
    started.resolve();
    await finish.promise;
    res.end(" data");
  }, async () => {
    checks++;
    if (!allowed) throw new Refusal(403, "Denied.");
  });
  const answer = get("/");
  await started.promise;
  allowed = false;
  finish.resolve();
  const result = await answer;
  assert.equal(checks, 1);
  assert.equal(result.status, 403);
  assert.equal(result.body, "Denied.");
  assert(!result.headers["content-type"]);
});

test("bounded uploads and responses include chunked bodies, early closes and upgrades", async t => {
  let calls = 0;
  const get = await preview(t, (req, res) => {
    calls++;
    if (req.url === "/close") return res.destroy();
    if (req.url === "/upgrade") return res.writeHead(101, { connection: "Upgrade", upgrade: "test" }).end();
    res.write(Buffer.alloc(8 * 1024 * 1024));
    res.end("!");
  });
  const body = Buffer.alloc(1024 * 1024 + 1);
  const early = await get("/", {
    method: "POST", headers: { "content-length": String(body.length), connection: "keep-alive" },
  });
  assert.equal(early.status, 413);
  assert.equal(early.headers.connection, "close");
  assert.equal((await get("/", { method: "POST", body })).status, 413);
  assert.equal((await get("/", { method: "POST", headers: { "transfer-encoding": "chunked" }, body })).status, 413);
  assert.equal((await get("/", { headers: { "content-length": "1" }, body: "x" })).status, 400);
  assert.equal(calls, 0);
  for (const path of ["/", "/close", "/upgrade"]) assert.equal((await get(path)).status, 502);
});

test("the relay cuts off a stalled preview even after receiving headers", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const started = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const get = await preview(t, (_, res) => {
    res.once("close", closed.resolve);
    res.write("not complete");
    started.resolve();
  });
  const answer = get("/");
  await started.promise;
  t.mock.timers.tick(15_000);
  assert.equal((await answer).status, 502);
  await closed.promise;
});

test("a stalled upload never reaches the app and releases the client connection", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const local = await listen(t, () => assert.fail("partial upload forwarded"));
  const port = await listen(t, async (req, res) => {
    const operation = relay(req, res, local, async () => {});
    t.mock.timers.tick(15_000);
    await assert.rejects(operation, { status: 502 });
    res.writeHead(502).end();
  });
  const client = request({ host, port, method: "POST", headers: { "content-length": "100" } });
  client.write("partial");
  const [response] = await once(client, "response");
  assert.equal(response.statusCode, 502);
  assert.equal(response.headers.connection, "close");
  response.resume();
  await once(response, "end");
});

test("a preview write revoked while the upload is buffered never reaches the application", async t => {
  let calls = 0;
  const local = await listen(t, (_, res) => { calls++; res.end(); });
  const started = Promise.withResolvers();
  let allowed = true;
  const port = await listen(t, async (req, res) => {
    req.once("data", started.resolve);
    try { await relay(req, res, local, async () => allowed); }
    catch (error) { res.writeHead(error.status).end(); }
  });
  const client = request({ host, port, method: "POST" });
  client.write("part");
  await started.promise;
  allowed = false;
  client.end("two");
  const [response] = await once(client, "response");
  response.resume();
  assert.equal(response.statusCode, 403);
  assert.equal(calls, 0);
});

function child() {
  return Object.assign(new EventEmitter(), {
    exitCode: null,
    kill() { this.exitCode = 0; this.emit("exit"); },
  });
}

const machine = { id: "machine", provider: "bx_test" };

test("concurrent opens share a tunnel; stale children and changed VMs never share it", async t => {
  const local = await listen(t, (_, res) => res.end());
  const children = [];
  const tunnels = portRelay((vm, remote, port) => {
    assert.equal(remote, 3000);
    assert.equal(port, local);
    children.push({ vm, child: child() });
    return children.at(-1).child;
  }, async () => local);
  const open = () => tunnels.port(machine, 3000);
  assert.deepEqual(await Promise.all([open(), open(), open()]), [local, local, local]);
  assert.equal(children.length, 1);
  children[0].child.kill();
  await open();
  assert.equal(children.length, 2);
  await tunnels.port({ ...machine, provider: "bx_new" }, 3000);
  assert.equal(children[2].vm, "bx_new");
  assert.equal(children[1].child.exitCode, 0);
  tunnels.disconnect("other");
  assert.equal(children[2].child.exitCode, null);
  tunnels.disconnect(machine.id);
  assert.equal(children[2].child.exitCode, 0);
  for (const remote of [7317, 7412, 0, 65536]) await assert.rejects(tunnels.port(machine, remote), { status: 400 });
});

test("disconnect cancels pending opens; failed binds and idle tunnels kill their children", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const children = [];
  const pending = Promise.withResolvers();
  let available = pending.promise;
  const tunnels = portRelay(() => {
    children.push(child());
    return children.at(-1);
  }, async () => available);
  const open = () => tunnels.port(machine, 3000);
  const first = open();
  tunnels.disconnect(machine.id);
  await assert.rejects(first, { status: 502 });
  const server = tcpServer().listen(0, host);
  await once(server, "listening");
  available = server.address().port;
  await new Promise(resolve => server.close(resolve));
  pending.resolve(available);
  const second = open();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(5000);
  await assert.rejects(second, { status: 502 });
  assert.equal(children.length, 1);
  assert.equal(children[0].exitCode, 0);
  available = await listen(t, (_, res) => res.end());
  await open();
  t.mock.timers.tick(60_000);
  assert.equal(children[1].exitCode, 0);
});

test("a machine cannot queue unbounded tunnel starts", async () => {
  const tunnels = portRelay(() => assert.fail(), () => new Promise(() => {}));
  const pending = Array.from({ length: 8 }, (_, i) => tunnels.port(machine, 3000 + i));
  await assert.rejects(tunnels.port(machine, 3008), { status: 503 });
  tunnels.disconnect();
  await Promise.all(pending.map(p => assert.rejects(p, { status: 502 })));
});
