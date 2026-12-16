import { createServer } from "node:http";
import { now, secret, hash } from "./store.mjs";
import { Refusal, field, requireThat } from "./plans.mjs";
import { checkPort } from "./machineTools.mjs";
import { relay } from "./portRelay.mjs";

const signIn = "Open this preview from Machine in Carbon to sign in.";
const bootstrap = `<!doctype html><meta charset="utf-8"><title>Carbon preview</title>
<p>Opening preview…</p><script>
const code=location.hash.slice(1);
history.replaceState(null,"","/_carbon/open");
fetch("/_carbon/redeem",{method:"POST",body:code}).then(async r=>{
  if(r.ok) location.replace("/");
  else document.querySelector("p").textContent=await r.text();
}).catch(()=>document.querySelector("p").textContent="Open the preview again from Carbon.");
</script>`;

export function previews({ domain, url, store, fleet, driver, environment, sharing }) {
  const api = new URL(url).hostname;
  if (!/^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(domain) ||
      api === domain || api.endsWith("." + domain) || domain.endsWith("." + api)) {
    throw Error("Use a dedicated preview domain outside the Carbon API domain.");
  }
  const tickets = new Map();
  const origin = id => `https://${id}.${domain}`;
  const scope = sharing?.scope ?? ((m, p) => !!p.shared);
  async function signedIn(session, uid) {
    const login = await store.one(`SELECT "expiresAt" FROM "session" WHERE id=? AND "userId"=?`, session, uid);
    requireThat(new Date(login?.expiresAt).getTime() > Date.now(), signIn, 401);
  }
  function grant(details, ttl) {
    for (const [key, value] of tickets) if (value.until <= now()) tickets.delete(key);
    requireThat(tickets.size < 10000, "Too many preview sessions.", 429);
    const token = secret();
    tickets.set(hash(token), { ...details, until: Math.min(now() + ttl, details.expires) });
    return token;
  }
  function forget(id) {
    for (const [key, value] of tickets) if (value.id === id) tickets.delete(key);
  }
  function running(m) {
    requireThat(m.state === "running" && m.deadline > now(), "Resume the machine in Carbon, then reload this link.", 409);
  }
  async function dispatch(action, w, user, data, session) {
    const owner = !["previewList", "previewOpen"].includes(action);
    const m = await fleet.access(w.id, user.id, field(data.id, "machine"), owner);
    if (action !== "previewRevoke") await fleet.requireSettled(m.id);
    requireThat(m.project && ["atom","task"].includes(m.kind) && !["deleting","deleted"].includes(m.state), "No project machine.", 404);
    if (action === "previewList") {
      const rows = await store.all("SELECT * FROM port_previews WHERE machine=? ORDER BY port", m.id);
      const links = [];
      for (const p of rows) {
        const shared = !!await scope(m, p, user.id);
        if (!shared && m.creator !== user.id) continue;
        checkPort(p.port);
        links.push({ id: p.id, port: p.port, shared, url: origin(p.id) });
      }
      return links;
    }
    if (action === "previewCreate") {
      running(m);
      checkPort(data.port);
      await store.atomic(async () => {
        await store.one("SELECT id FROM machines WHERE id=?" + store.lock, m.id);
        const { count } = await store.one("SELECT COUNT(*) AS count FROM port_previews WHERE machine=?", m.id);
        requireThat(Number(count) < 8, "Revoke an existing preview first.", 409);
        await store.run("INSERT INTO port_previews VALUES(?,?,?,0) ON CONFLICT(machine,port) DO NOTHING",
          hash(secret()).slice(0, 32), m.id, data.port);
      });
      return;
    }
    const p = await store.one("SELECT * FROM port_previews WHERE machine=? AND id=?", m.id, field(data.preview, "preview"));
    const audience = p && await scope(m, p, user.id);
    requireThat(p && (audience || user.id === m.creator), "Preview unavailable.", 403);
    if (action === "previewOpen") {
      running(m);
      checkPort(p.port);
      const expires = Math.floor(new Date(session.expiresAt).getTime() / 1000);
      requireThat(expires > now(), signIn, 401);
      await signedIn(session.id, user.id);
      const code = grant({ id: p.id, workspace: w.id, uid: user.id, session: session.id, expires, audience, once: true }, 60);
      return { url: origin(p.id) + "/_carbon/open#" + code };
    }
    if (action === "previewShare") {
      requireThat(typeof data.shared === "boolean", "Choose who can use this preview.");
      if (sharing) await sharing.change(m, p, data.shared, data.grant);
      else await store.run("UPDATE port_previews SET shared=? WHERE id=?", Number(data.shared), p.id);
    } else {
      requireThat(action === "previewRevoke", "Unknown preview action.");
      await store.run("DELETE FROM port_previews WHERE id=?", p.id);
    }
    forget(p.id);
  }
  async function handle(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "worker-src 'none'; frame-ancestors 'none'");
    try {
      const host = req.headers.host ?? "";
      const id = host.split(".")[0];
      requireThat(/^[0-9a-f]{32}$/.test(id) && host === `${id}.${domain}` && /^\/(?!\/)/.test(req.url), "Unknown preview.", 404);
      requireThat(!req.headers["service-worker"] && !["serviceworker", "sharedworker"].includes(req.headers["sec-fetch-dest"]),
        "Workers are disabled.", 403);
      requireThat(req.headers.origin === origin(id) || (!req.headers.origin && ["GET","HEAD"].includes(req.method)), "Unknown origin.", 403);
      if (req.url === "/_carbon/open" && req.method === "GET") {
        res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'");
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(bootstrap);
      }
      const redeem = req.url === "/_carbon/redeem";
      let code = req.headers.cookie?.match(/(?:^|; *)__Host-carbon=([\w-]{43})(?:$|;)/)?.[1];
      if (redeem) {
        requireThat(req.method === "POST" && req.headers["content-length"] === "43", signIn, 401);
        code = "";
        for await (const bytes of req) code += bytes;
      }
      const key = hash(code ?? "");
      const t = tickets.get(key);
      requireThat(t?.id === id && t.once === redeem, signIn, 401);
      if (redeem) tickets.delete(key);
      const authorize = async () => {
        requireThat(t.until > now() && (redeem || tickets.has(key)), signIn, 401);
        await signedIn(t.session, t.uid);
        const p = await store.one("SELECT * FROM port_previews WHERE id=?", id);
        requireThat(p, "Preview revoked.", 403);
        const m = await fleet.access(t.workspace, t.uid, p.machine, !t.audience);
        requireThat(t.audience === await scope(m, p, t.uid), "Preview revoked.", 403);
        await fleet.requireSettled(m.id);
        running(m);
        requireThat(!await environment.invalid(m.id), "Resume to reload this environment.", 409);
        return { m, port: p.port };
      };
      const { m, port } = await authorize();
      if (redeem) {
        const token = grant({ ...t, once: false }, 1800);
        res.setHeader("Set-Cookie", `__Host-carbon=${token}; Path=/; Max-Age=1800; Secure; HttpOnly; SameSite=Strict`);
        return res.writeHead(204).end();
      }
      checkPort(port);
      const local = await driver.previewPort(m, port);
      await authorize();
      await fleet.touch(m.id);
      res.setHeader("Referrer-Policy", "same-origin");
      await relay(req, res, local, authorize);
    } catch (e) {
      if (res.headersSent) return res.destroy();
      res.writeHead(e instanceof Refusal ? e.status : 502, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(e instanceof Refusal ? e.message : "Couldn’t reach this preview. Check the service on the machine.");
    }
  }
  return { dispatch, server: createServer(handle) };
}
