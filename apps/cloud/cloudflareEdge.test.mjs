import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import edge from "./cloudflare/edge.mjs";

const api = "https://cloud.example.test";
const domain = "apps.preview.test";
const preview = `https://${"a".repeat(32)}.${domain}`;
const ip = "192.0.2.7", other = "198.51.100.8";
const id = "9a467e70-038d-45e0-ac42-f4bc501e52a3";
const ticket = "T".repeat(43);
const handoff = "/handoff/" + ticket;
const cookie = "__Host-carbon=" + "C".repeat(43);
const setCookie = `${cookie}; Path=/; Max-Age=1800; Secure; HttpOnly; SameSite=Strict`;
const desktop = "tauri://localhost";
const login = "/api/auth/sign-in/email";
const json = { "content-type": "application/json" };
const poison = {
  "x-carbon-host": "another.site, attacker.site", forwarded: "host=attacker.site",
  "x-forwarded-host": "attacker.site", "x-forwarded-for": ip, "x-real-ip": ip, "x-forwarded-proto": "http",
  "cf-access-jwt-assertion": "identity", referer: api + handoff, "x-http-method-override": "GET",
  cookie: `other=private; ${cookie}; session=secret`, authorization: "Bearer native", origin: desktop,
};

function fixture(reply = () => new Response("{}")) {
  const calls = [], limits = [];
  const env = { API_ORIGIN: api, PREVIEW_DOMAIN: domain, BETA_IPS: `${ip}, 2001:db8::7`, DEPLOYMENT: "hosted-test", ACTIVATE: "hosted-test" };
  for (const service of ["API", "BILLING", "PREVIEW", "SETUP"]) {
    env[service] = { async fetch(request) {
      calls.push({ service, request });
      return reply(request, service);
    } };
  }
  for (const bucket of ["API_LIMIT", "AUTH_LIMIT", "PREVIEW_LIMIT"]) {
    env[bucket] = { async limit(input) { limits.push([bucket, input]); return { success: true }; } };
  }
  async function send(path, { host = api, method = "GET", headers, body, client = ip } = {}) {
    const input = new Headers(headers);
    if (client) input.set("cf-connecting-ip", client);
    const result = await edge.fetch(new Request(host + path, { headers: input, method, body, duplex: "half" }), env);
    assert.match(result.headers.get("cache-control"), /^no-store/);
    assert.equal(result.headers.get("strict-transport-security"), "max-age=31536000");
    assert.equal(result.headers.get("x-content-type-options"), "nosniff");
    assert.equal(result.headers.get("referrer-policy"), "no-referrer");
    return result;
  }
  return { env, send, calls, limits };
}

test("missing activation, malformed pins, absent or aliased private services and rate bindings disable all ingress", async () => {
  const { env, send, calls, limits } = fixture();
  const base = { ...env };
  for (const change of [
    ...Object.keys(env).map(name => ({ [name]: undefined })), { ACTIVATE: "other" }, { API: {} }, { BILLING: env.API },
    { PREVIEW_LIMIT: env.AUTH_LIMIT }, { API_LIMIT: {} },
    ...["", "xy", "abc.DEF", "-test", "replace-me", "a".repeat(46)].map(DEPLOYMENT => ({ DEPLOYMENT, ACTIVATE: DEPLOYMENT })),
    ...["http://cloud.example.test", api + "/", api + ":8080", api + "?x", api + ".", "https://user@cloud.example.test",
      "https://127.0.0.1", "https://[::1]", "https://api.localhost", "https://dev.workers.dev", "https://dev.pages.dev"]
      .map(API_ORIGIN => ({ API_ORIGIN })),
    ...["example.test", "site.example.test", "apps-.other.test", "*.other.test", "127.0.0.1", "x.local", "apps.workers.dev",
      "https://a.test", "a.test:1234"].map(PREVIEW_DOMAIN => ({ PREVIEW_DOMAIN })),
    ...["", "*", ip + ",", ip + "/24", ip + ",other", "01.02.03.04", "1000.0.0.1", ":::", "0.0.0.0/0"].map(BETA_IPS => ({ BETA_IPS })),
  ]) {
    Object.assign(env, base, change);
    assert.equal((await send("/plans")).status, 503, JSON.stringify(change));
  }
  assert.deepEqual([calls, limits], [[], []]);
});

test("only exact Cloudflare client IPs get beta access, including handoff, setup and preview hosts", async () => {
  const { send, calls, limits } = fixture();
  for (const client of [null, ip + "0", other, ip + ", " + other, "2001:0db8::7", "not an IP"]) {
    for (const [path, opts] of [["/plans"], [handoff], ["/provision", { method: "POST" }], ["/", { host: preview }]]) {
      assert.equal((await send(path, { headers: poison, client, ...opts })).status, 403);
    }
  }
  assert.equal((await send("/plans", { headers: { "cf-worker": "same.zone" } })).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await send("/plans", { client: "2001:db8::7" })).status, 200);
  assert.deepEqual(limits, [["API_LIMIT", { key: "2001:db8::7" }]]);
});

test("host and path checks never dispatch ambiguous URLs, workers.dev, unknown routes or automation webhooks", async () => {
  const { send, calls } = fixture();
  for (const host of ["http://cloud.example.test", api + ":8080", api + ".other.test", "https://dev.workers.dev",
    preview.replace("https:", "http:"), preview.slice(0, -1), preview.replace("aaa", "ggg"), preview + ".other.test",
    preview.replace("https://", "https://extra."), preview.replace("aaa", "aa"), preview + ":9999"]) {
    assert.equal((await send("/health", { host })).status, 421);
  }
  assert.equal((await send("/plans", { headers: { host: "other.test" } })).status, 421);
  for (const path of ["//polar", "/%70olar", "/api//auth/sign-in/email", "/api%2fv1%2ftasks", "/plans#x", "/polar?"]) {
    assert.equal((await send(path)).status, 400);
  }
  for (const path of ["/", "/api/auth/sign-up/email", "/api/auth/get-session", "/api/v1/task", "/api/v1/tasks/abc/replies",
    "/api/v1/requests/abc", "/api/v1/usage?k=v", "/api/v1/tasks/" + id + "/history", "/workflows/unknown", "/team/invite",
    "/desktop/other", "/onboarding/admin", "/fixture/checkout", "/_carbon/redeem", "/github/events", "/automation-events/" + id,
    "/polar/", "/polar?extra", "/provision?extra", handoff + "?extra", handoff.slice(0, -1), handoff + "a", "/plans/"]) {
    assert.equal((await send(path, { method: "POST" })).status, 404, path);
  }
  for (const [path, method] of [["/health", "HEAD"], ["/plans", "POST"], ["/overview", "GET"], ["/api/v1/tasks", "GET"],
    ["/provision", "GET"], ["/polar", "GET"], ["/polar", "OPTIONS"], [handoff, "POST"], [handoff, "OPTIONS"]]) {
    assert.equal((await send(path, { method })).status, 405);
  }
  assert.equal((await send("/provision", { method: "OPTIONS", headers: { "access-control-request-method": "GET" } })).status, 405);
  assert.equal(calls.length, 0);
});

test("the hosted desktop and task API use exact methods, the original URL and per-client rate buckets", async () => {
  const { send, calls, limits } = fixture();
  for (const [method, bucket, routes] of [
    ["GET", "API_LIMIT", ["/plans", "/health", "/return", "/return?status=ok&token=a%2Fb", "/api/v1/usage",
      `/api/v1/tasks/${id}/events`, `/api/v1/requests/${id}`]],
    ["POST", "AUTH_LIMIT", [login, "/api/auth/sign-out", "/onboarding/start", "/onboarding/finish", "/onboarding/workspace", "/onboarding/setup"]],
    ["POST", "API_LIMIT", ["/apiKeyList", "/apiKeyCreate", "/apiKeyRevoke", "/checkout", "/portal", "/overview", "/team/revoke",
      "/desktop/read", "/desktop/create", "/desktop/reply", "/desktop/receipt", "/workflows/submit", "/workflows/receipt",
      "/api/v1/tasks", `/api/v1/tasks/${id}/replies`]],
  ]) {
    for (const path of routes) {
      const body = method === "POST" ? "{}" : undefined;
      assert.equal((await send(path, { method, body, headers: json })).status, 200);
      assert.deepEqual(limits.at(-1), [bucket, { key: ip }]);
      const { service, request } = calls.at(-1);
      assert.equal(service, "API");
      assert.equal(request.method, method);
      assert.equal(request.url, api + path);
      assert.equal(request.redirect, "manual");
      assert.equal(request.cache, "no-store");
      assert.equal(await request.text(), body ?? "");
    }
  }
});

test("only API and setup receive native bearer and origin; the sign-in token is exposed without cookies", async () => {
  const { send, calls } = fixture(request => new Response(null, { status: request.method === "OPTIONS" ? 204 : 200,
    headers: { "set-auth-token": "signed", "set-cookie": "browser=secret", "access-control-allow-origin": desktop,
      "access-control-expose-headers": "set-auth-token", "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "Content-Type, Authorization", "cache-control": "public", "x-debug": "secret" } }));
  for (const path of [login, "/provision"]) {
    for (const method of ["POST", "OPTIONS"]) {
      const response = await send(path, { method, headers: { ...poison, ...json }, body: method === "POST" ? "{}" : undefined });
      const { service, request } = calls.at(-1);
      assert.equal(service, path === login ? "API" : "SETUP");
      assert.equal(request.url, api + path);
      assert.deepEqual(Object.fromEntries(request.headers), {
        authorization: "Bearer native", ...json, origin: desktop, "x-carbon-host": "cloud.example.test",
      });
      assert.equal(response.status, method === "POST" ? 200 : 204);
      assert.equal(response.headers.get("access-control-allow-origin"), desktop);
      assert.equal(response.headers.get("access-control-expose-headers"), "set-auth-token");
      assert.equal(response.headers.get("set-auth-token"), path === login && method === "POST" ? "signed" : null);
      for (const key of ["set-cookie", "x-debug"]) assert(!response.headers.has(key));
    }
    for (const origin of [preview, "null", "http://localhost:1420", "https://tauri.localhost.bad"]) {
      assert.equal((await send(path, { method: "OPTIONS", headers: { origin } })).status, 403);
    }
  }
  assert.equal(calls.length, 4);
});

test("GET events preserves its cursor and streams without waiting for completion", async () => {
  let stream;
  const { send, calls } = fixture(() => new Response(new ReadableStream({ start(controller) { stream = controller; } }),
    { headers: { "content-type": "text/event-stream; charset=utf-8" } }));
  const result = await send(`/api/v1/tasks/${id}/events`, { headers: { ...poison, "last-event-id": "42" } });
  assert.equal(calls[0].request.headers.get("last-event-id"), "42");
  assert.equal(result.headers.get("cache-control"), "no-store, no-transform");
  const reader = result.body.getReader();
  stream.enqueue(new TextEncoder().encode(": keep-alive\n\n"));
  assert.equal(new TextDecoder().decode((await reader.read()).value), ": keep-alive\n\n");
  await reader.cancel();
});

test("only an exact public Polar POST passes signature metadata and unchanged bytes to private billing", async () => {
  const body = new TextEncoder().encode('  {\r\n  "event": "café \\u00a0"\n}\n');
  const sign = bytes => "v1," + createHmac("sha256", "fixture-only").update("msg_fixture.123.").update(bytes).digest("base64");
  const webhook = { "webhook-id": "msg_fixture", "webhook-timestamp": "123", "webhook-signature": sign(body) };
  const { send, calls, limits } = fixture(async request => {
    const received = await request.bytes();
    return new Response(null, { status: sign(received) === request.headers.get("webhook-signature") ? 204 : 400 });
  });
  const opts = { method: "POST", headers: { ...poison, ...json, ...webhook }, client: other, body };
  for (const header of Object.keys(webhook)) {
    assert.equal((await send("/polar", { ...opts, headers: { ...opts.headers, [header]: "" } })).status, 400);
  }
  for (const path of ["/polar?extra", "/polar/", "/automation-events/" + id, "/provision", handoff]) {
    assert((await send(path, opts)).status >= 400);
  }
  assert.equal((await send("/polar", { ...opts, host: preview, headers: { ...opts.headers, origin: preview } })).status, 403);
  assert.equal((await send("/polar", { ...opts, client: null })).status, 403);
  assert.equal(calls.length, 0);
  assert.equal((await send("/polar", opts)).status, 204);
  assert.deepEqual(limits.at(-1), ["API_LIMIT", { key: other }]);
  assert.equal(calls[0].service, "BILLING");
  assert.equal(calls[0].request.redirect, "manual");
  assert.deepEqual(Object.fromEntries(calls[0].request.headers), { ...json, ...webhook, "x-carbon-host": "cloud.example.test" });
  assert.equal((await send("/polar", { ...opts, body: body.slice(1) })).status, 400);
  assert.equal(calls.length, 2);
});

test("handoff passes no client credentials and returns only a manual approved Polar redirect", async () => {
  for (const [location, approved] of [["https://polar.sh/checkout/test", true], ["https://polar.sh/team/portal/?customer_session_token=fixture", true],
    ["https://polar.sh.attacker.test/checkout/test", false], ["https://polar.sh/logout", false], [api + handoff, false]]) {
    const { send, calls } = fixture(() => new Response("private", { status: 303, headers: { location, "set-cookie": "private" } }));
    const response = await send(handoff, { headers: poison });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].service, "BILLING");
    assert.equal(calls[0].request.redirect, "manual");
    assert.deepEqual(Object.fromEntries(calls[0].request.headers), { "x-carbon-host": "cloud.example.test" });
    assert.equal(response.status, approved ? 303 : 502);
    assert.equal(response.headers.get("location"), approved ? location : null);
    assert(!response.headers.has("set-cookie"));
    assert(!(await response.text()).includes("private"));
  }
});

test("only the isolated preview receives its cookie and can set one on redemption", async () => {
  const { send, calls, limits } = fixture(request => {
    const redeem = request.url.endsWith("/_carbon/redeem");
    return new Response(null, { status: redeem ? 204 : 200, headers: {
      "set-cookie": setCookie, "set-auth-token": "secret", "content-security-policy": "worker-src 'none'; frame-ancestors 'none'",
      "access-control-allow-origin": "*", "cross-origin-opener-policy": "same-origin", "content-range": "bytes 1-4/6",
    } });
  });
  const host = preview;
  const headers = { ...poison, origin: host, range: "bytes=1-4", "webhook-signature": "private" };
  const response = await send("/_carbon/redeem", { method: "POST", host, headers, body: ticket });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("set-cookie"), setCookie);
  assert.equal(await calls[0].request.text(), ticket);
  for (const method of ["GET", "HEAD", "POST", "PATCH", "DELETE", "OPTIONS", "PUT"]) {
    const path = "/assets/app%20file?query=a%2Fb";
    const result = await send(path, { host, headers, method });
    assert.deepEqual(limits.at(-1), ["PREVIEW_LIMIT", { key: ip }]);
    const { service, request } = calls.at(-1);
    assert.equal(service, "PREVIEW");
    assert.equal(request.url, host + path);
    assert.deepEqual(Object.fromEntries(request.headers), {
      origin: host, cookie, range: headers.range, "x-carbon-host": new URL(host).host,
    });
    assert.equal(result.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.equal(result.headers.get("content-range"), "bytes 1-4/6");
    assert.match(result.headers.get("content-security-policy"), /worker-src 'none'/);
    for (const key of ["access-control-allow-origin", "set-cookie", "set-auth-token"]) assert(!result.headers.has(key));
  }
});

test("preview refuses cross-origin writes, workers, reserved paths, upgrades and external redirects", async () => {
  const { send, calls } = fixture(() => Response.redirect(api + handoff));
  for (const headers of [{ origin: api }, { origin: "null" }, { "service-worker": "script" }, { "sec-fetch-dest": "sharedworker" },
    { "sec-fetch-dest": "ServiceWorker" }, { upgrade: "websocket" }]) {
    assert((await send("/", { host: preview, headers })).status >= 400);
  }
  for (const [path, method] of [["/", "PUT"], ["/_carbon/open", "POST"], ["/_carbon/redeem", "GET"],
    ["/_carbon/redeem?ticket", "POST"], ["/_carbon/other", "GET"], ["//other.test", "GET"]]) {
    assert((await send(path, { host: preview, method })).status >= 400);
  }
  assert.equal(calls.length, 0);
  assert.equal((await send("/_carbon/open", { host: preview })).status, 502);
  assert.equal(calls.length, 1);
  for (const options of [{ status: 200 }, { status: 204 }, { status: 204, headers: { "set-cookie": "unauthorized=secret" } }]) {
    const bad = fixture(() => new Response(null, options));
    const result = await bad.send("/_carbon/redeem", { host: preview, method: "POST", body: ticket, headers: { origin: preview } });
    assert.equal(result.status, 502);
    assert(!result.headers.has("set-cookie"));
  }
  const valid = fixture(() => new Response(null, { status: 302, headers: { location: "/login?next=%2F" } }));
  const result = await valid.send("/", { host: preview });
  assert.equal(result.headers.get("location"), "/login?next=%2F");
});

test("limits apply before dispatch, including streamed uploads with missing or false lengths", async () => {
  const { send, calls } = fixture();
  for (const [path, max, host = api] of [["/onboarding/start", 16383], ["/desktop/reply", 100 * 1024 - 1],
    ["/provision", 128 * 1024 - 1], ["/polar", 512 * 1024 - 1], ["/upload", 1024 * 1024, preview]]) {
    const headers = { ...json, origin: host, "webhook-id": "msg", "webhook-timestamp": "123", "webhook-signature": "v1,fixture" };
    const opts = { host, method: "POST", headers };
    const body = new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array(max));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    } });
    const before = calls.length;
    assert.equal((await send(path, { ...opts, body })).status, 413);
    for (const length of ["1", "3", "-1", "1,2", String(max + 1)]) {
      assert((await send(path, { ...opts, body: "{}", headers: { ...headers, "content-length": length } })).status >= 400);
    }
    assert.equal((await send(path, { ...opts, body: "{}", headers: { ...headers, "content-encoding": "gzip" } })).status, 415);
    assert.equal(calls.length, before);
    await send(path, { ...opts, body: new Uint8Array(max) });
    assert.equal(calls.length, before + 1);
    assert.equal((await calls.at(-1).request.bytes()).length, max);
  }
});

test("throttles and service errors fail closed without a retry or reflecting secrets", async () => {
  const { env, send, calls } = fixture(() => { throw Error("failed " + handoff); });
  for (const [limit, status] of [[() => ({ success: false }), 429], [() => ({}), 503], [() => ({ success: "true" }), 503],
    [() => { throw Error(handoff); }, 503], [() => ({ success: true }), 503]]) {
    env.API_LIMIT = { limit };
    const result = await send(handoff, { headers: poison });
    assert.equal(result.status, status);
    assert(!(await result.text()).includes(ticket));
    assert(!JSON.stringify(Object.fromEntries(result.headers)).includes(ticket));
  }
  assert.equal(calls.length, 1);
  const redirect = fixture(() => Response.redirect(api + handoff));
  assert.equal((await redirect.send("/plans")).status, 502);
  assert.equal(redirect.calls.length, 1);
});
