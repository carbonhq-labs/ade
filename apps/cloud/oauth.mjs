import { getSessionCookie } from "better-auth/cookies";
import { hash, now, secret } from "./store.mjs";
import { requireThat } from "./plans.mjs";

export function providers(env) {
  const entries = {};
  for (const id of ["github", "google"]) {
    const clientId = env[id.toUpperCase() + "_CLIENT_ID"];
    const clientSecret = env[id.toUpperCase() + "_CLIENT_SECRET"];
    if (clientId && clientSecret) entries[id] = { clientId, clientSecret };
  }
  return entries;
}

export function desktopLogin(auth, social, url, store) {
  return async (req, res, path) => {
    const [, , provider, challenge, flow] = path.split("/");
    if (provider === "exchange") {
      const verifier = req.headers.authorization?.slice(7) ?? "";
      const item = await store.one("DELETE FROM login_codes WHERE id=? AND challenge=? AND expires>? RETURNING token", hash(challenge), hash(verifier), now());
      requireThat(item, "Sign-in code expired or invalid.", 401);
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ token: item.token, newAccount: challenge.startsWith("new.") }));
    }
    requireThat(/^[a-f0-9]{64}$/.test(challenge), "Check the sign-in link.");
    if (provider === "complete") {
      const headers = new Headers({ cookie: req.headers.cookie ?? "" });
      const session = await auth.api.getSession({ headers });
      const token = getSessionCookie(headers);
      requireThat(session && token, "Sign in again.", 401);
      const code = (flow === "new" ? "new." : "") + secret().slice(0, 12);
      await store.run("DELETE FROM login_codes WHERE expires<=?", now());
      await store.run("INSERT INTO login_codes VALUES(?,?,?,?)", hash(code), challenge, token, now() + 120);
      res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end(`<!doctype html><title>Carbon</title><h1>Finish signing in to Carbon</h1>
        <p>Enter this code in the Carbon app where you started sign-in. Never send it to anyone.</p><h2>${code}</h2>`);
    }
    requireThat(Object.hasOwn(social, provider), "This provider is not configured.", 404);
    const result = await auth.api.signInSocial({ asResponse: true, body: {
      provider, callbackURL: url + "/login/complete/" + challenge,
      newUserCallbackURL: url + "/login/complete/" + challenge + "/new", disableRedirect: true,
    } });
    const data = await result.json();
    requireThat(result.ok && data.url, "Couldn’t open sign-in.", 502);
    res.writeHead(302, { Location: data.url, "Set-Cookie": result.headers.getSetCookie() });
    res.end();
  };
}
