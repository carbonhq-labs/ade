import { billing, liveCheckout, polarId } from "./billing.mjs";
import { now, plans, Refusal, requireThat } from "./plans.mjs";
import { hash, secret } from "./store.mjs";

export const checkoutSchema = `
  CREATE TABLE IF NOT EXISTS split_checkout_tickets(
    digest TEXT UNIQUE, workspace TEXT NOT NULL, member TEXT NOT NULL, action TEXT NOT NULL,
    plan TEXT, expires INTEGER NOT NULL,
    FOREIGN KEY(workspace,member) REFERENCES members(workspace,"user") ON DELETE CASCADE,
    CHECK ((action='checkout' AND plan IS NOT NULL) OR (action='portal' AND plan IS NULL))
  );`;

const lifetime = 60;
const invalid = "Invalid or expired billing link.";
const loopback = value => typeof value === "string" && /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(value) &&
  URL.canParse(value) && new URL(value).origin === value;

function destination(link, action, { profile, billingUrl, polar }, token) {
  const url = typeof link === "string" && link.length <= 4096 && URL.canParse(link) && new URL(link);
  requireThat(url && url.href === link && !url.username && !url.password && !url.hash, "Invalid billing URL.", 502);
  if (profile === "boat") {
    requireThat(url.origin === "https://polar.sh" && typeof token === "string" && /^[\w-]+$/.test(token) &&
      (action === "checkout" ? url.pathname === `/checkout/${token}` && !url.search :
        /^\/[\w-]+\/portal\/?$/.test(url.pathname) && url.search === `?customer_session_token=${token}`),
      "Invalid billing URL.", 502);
    return url.href;
  }
  const sandbox = url.origin === "https://sandbox.polar.sh" && (action === "checkout"
    ? /^\/checkout(?:\/[\w-]+)?\/?$/.test(url.pathname)
    : /^\/[\w-]+\/portal\/?$/.test(url.pathname));
  const fixture = polar.demo && url.origin === billingUrl && /^\/fixture\/[\w-]+$/.test(url.pathname) && !url.search;
  requireThat(sandbox || fixture, "Invalid billing URL.", 502);
  return url.href;
}

async function request(call, ...args) {
  try { return await call(...args, { timeout: 5 }); }
  catch { throw new Refusal(502, "Polar is unavailable."); }
}

async function openLink(store, config, w, { action, plan }) {
  const { api, products, organizationId } = config.polar;
  const boat = config.profile === "boat";
  const linked = customer => customer?.id === w.customer && customer.external_id === w.id && customer.deleted_at == null &&
    (!boat || customer.organization_id === organizationId);
  const manifest = boat && action === "checkout" && await store.one("SELECT binding FROM split_manifest WHERE id=1");
  let token;
  if (w.customer) {
    const customer = await request(api.customers.getStateExternal, w.id);
    requireThat(linked(customer), "Customer mismatch.", 409);
    requireThat(action === "portal" || (Array.isArray(customer.active_subscriptions) && !customer.active_subscriptions.length),
      "Manage your existing subscription in Polar.", 409);
  }
  async function order(method, ...args) {
    const result = await request(api.checkouts[method], ...args);
    requireThat(result?.external_customer_id === w.id && (!w.customer || result.customer_id === w.customer) &&
      typeof result.id === "string" && /^[\w-]{1,128}$/.test(result.id) &&
      (method === "create" || result.id === w.checkout) &&
      (method === "get" || result.status === "open"), "Checkout mismatch.", 502);
    if (boat) {
      requireThat(result.organization_id === organizationId && result.metadata?.carbon_binding === manifest.binding &&
        (result.status !== "open" || (liveCheckout(result, config.polar) && result.is_payment_required === true &&
          result.return_url === config.url + "/return" && result.success_url === config.url + "/return" &&
          Date.parse(result.expires_at) > Date.now())),
        "Checkout mismatch.", 502);
      token = result.client_secret;
    }
    return result;
  }
  async function session(fields) {
    const result = await request(api.customerSessions.create, fields);
    requireThat(result && (result.customer_id === w.customer || (config.polar.demo && result.customer_id === undefined)),
      "Customer mismatch.", 502);
    if (boat) {
      requireThat(linked(result.customer) && result.return_url === config.url + "/return" &&
        Date.parse(result.expires_at) > Date.now(), "Customer session mismatch.", 502);
      token = result.token;
    }
    return result;
  }
  const { checkout, portal } = billing(store, { products, api: {
    checkouts: {
      get: id => order("get", id),
      update: (id, fields) => order("update", id, fields),
      create: fields => order("create", boat ? { ...fields, metadata: { carbon_binding: manifest.binding } } : fields),
    },
    customerSessions: { create: session },
  } }, config.url);
  const result = action === "checkout" ? await checkout(w.id, plan) : await portal(w);
  const link = destination(result.url, action, config, token);
  if (boat && action === "checkout" && w.customer) {
    await store.run("DELETE FROM split_billing_retries WHERE workspace=?", w.id);
  }
  return link;
}

export function splitCheckout(store, config) {
  const { billingUrl, url, polar } = config;
  const boat = config.profile === "boat";
  if (boat) {
    requireThat(billingUrl === url && typeof url === "string" && url.startsWith("https://") && URL.canParse(url) &&
      new URL(url).origin === url && !polar.demo && (config.role === "api" ? !polar.api && !polar.secret && !polar.live :
        config.role === "billing" && polar.api && polar.secret && polar.live === true && polarId(polar.organizationId)),
      "Use a dedicated hosted billing listener.", 503);
  } else {
    requireThat(!polar?.live && loopback(billingUrl) && loopback(url) && billingUrl !== url, "Use separate loopback billing and API origins.", 503);
  }

  async function owner(action, workspace, member, plan) {
    requireThat(action === "checkout" || action === "portal", "Unknown billing action.", 404);
    requireThat(action === "checkout" ? plans.some(p => p.id === plan) : plan == null, "Check the billing plan.");
    const w = await store.access(workspace, member, true);
    const user = await store.one(`SELECT "emailVerified" AS verified FROM "user" WHERE id=?`, member);
    requireThat(user?.verified === true || user?.verified === 1, "Verify your email first.", 403);
    if (action === "checkout") requireThat(!w.subscription && !w.plan, "Manage your existing subscription in Polar.", 409);
    else requireThat(w.customer, "Complete checkout first.");
    return w;
  }

  async function issue(action, workspace, member, plan, session) {
    requireThat(!boat || config.role === "api", "Only the API issues billing links.", 403);
    await owner(action, workspace, member, plan);
    const token = secret();
    await store.atomic(async () => {
      if (store.postgres) await store.one("SELECT pg_advisory_xact_lock(hashtext('split_checkout'))");
      const at = now();
      let expires = at + lifetime;
      if (boat && (config.delivery || session !== undefined)) {
        const login = await store.one(`SELECT "expiresAt" FROM session WHERE id=? AND "userId"=?` + store.lock, session, member);
        expires = Math.min(expires, Math.floor(new Date(login?.expiresAt).getTime() / 1000));
        requireThat(expires > now(), "Sign in again.", 403);
      }
      await store.run("DELETE FROM split_checkout_tickets WHERE expires<=?", at);
      const counts = await store.one(`SELECT COUNT(*) AS total, COUNT(CASE WHEN workspace=? THEN 1 END) AS requests
        FROM split_checkout_tickets`, workspace);
      requireThat(Number(counts.total) < 100 && Number(counts.requests) < 5, "Try billing again in a minute.", 429);
      await store.run("INSERT INTO split_checkout_tickets VALUES(?,?,?,?,?,?)", hash(token), workspace, member,
        action, plan ?? null, expires);
    });
    return { url: `${billingUrl}/handoff/${token}` };
  }

  async function redeem(token) {
    requireThat(polar?.api && polar.secret && (!boat || config.role === "billing"), "Billing is disabled.", 403);
    requireThat(typeof token === "string" && /^[\w-]{43}$/.test(token), invalid, 404);
    const ticket = await store.one(`UPDATE split_checkout_tickets SET digest=NULL WHERE digest=? AND expires>?
      RETURNING workspace,member,action,plan,expires`, hash(token), now());
    requireThat(ticket, invalid, 404);
    return store.atomic(async () => {
      const { action, workspace, member, plan } = ticket;
      await store.one("SELECT id FROM workspaces WHERE id=?" + store.lock, workspace);
      const w = await owner(action, workspace, member, plan);
      requireThat(ticket.expires > now(), invalid, 404);
      const link = await openLink(store, config, w, ticket);
      await owner(action, workspace, member, plan);
      return link;
    });
  }

  return { issue, redeem };
}
