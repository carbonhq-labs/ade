import { createHmac, createSecretKey, randomUUID, timingSafeEqual } from "node:crypto";
import { webhooks } from "@polar-sh/sdk/2026-10";
import { now, plans, Refusal, requireThat } from "./plans.mjs";
import { hash } from "./store.mjs";

export const splitBillingSchema = `
  CREATE TABLE IF NOT EXISTS split_billing_receipts(
    digest TEXT PRIMARY KEY, received INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS split_entitlements(
    workspace TEXT PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE,
    product TEXT NOT NULL, verified INTEGER NOT NULL, proof TEXT NOT NULL
  );`;

const day = 86400;
const identifier = value => typeof value === "string" && /^[\w-]{1,128}$/.test(value);
const seconds = date => typeof date === "string" ? Math.floor(Date.parse(date) / 1000) : NaN;

export function splitBilling(store, { api, products, secret }, proofSecret) {
  const key = createSecretKey(proofSecret);
  if (key.symmetricKeySize < 32 || proofSecret === secret || !Array.isArray(products) ||
      products.length !== plans.length || new Set(products).size !== plans.length || !products.every(identifier)) {
    throw new Error("Configure a separate billing proof key and one Polar product per plan.");
  }
  function proof(w, product, verified) {
    return createHmac("sha256", key).update(JSON.stringify(["carbon/split-billing/v1", w.id,
      w.customer, w.subscription, w.plan, product, w.period, w.expires, verified])).digest("hex");
  }
  async function verify(w) {
    const current = w?.id && await store.one(`SELECT w.*,e.product,e.verified,e.proof
      FROM workspaces w JOIN split_entitlements e ON e.workspace=w.id WHERE w.id=?`, w.id);
    const at = now();
    const index = plans.findIndex(p => p.id === current?.plan);
    requireThat(current && index >= 0 && products[index] === current.product &&
      ["customer","subscription","plan","period","expires"].every(field => current[field] === w[field]) &&
      current.period <= current.verified && current.verified <= at && at < current.verified + day && at < current.expires &&
      /^[0-9a-f]{64}$/.test(current.proof) && timingSafeEqual(Buffer.from(current.proof),
        Buffer.from(proof(current, current.product, current.verified))),
      "A verified paid subscription is required.", 402);
    return plans[index];
  }
  function entitlement(customer, sub, at) {
    const plan = plans[products.indexOf(sub?.product_id)];
    if (!plan || !identifier(sub.id) || sub.status !== "active" || sub.currency !== "usd" ||
        sub.amount !== plan.dollars * 100 || sub.recurring_interval !== "month" ||
        (sub.recurring_interval_count !== undefined && sub.recurring_interval_count !== 1)) return;
    const period = seconds(sub.current_period_start);
    const end = seconds(sub.current_period_end);
    const expires = sub.ends_at == null ? end : Math.min(end, seconds(sub.ends_at));
    if (period <= at && at < expires && end - period <= 32 * day) {
      return { id: customer.external_id, customer: customer.id, subscription: sub.id, plan: plan.id,
        product: sub.product_id, period, expires };
    }
  }
  async function webhook(body, headers) {
    requireThat(api && secret, "Billing deliveries are disabled.", 403);
    const normalized = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const event = await webhooks.validateEvent(body, normalized, secret).catch(() => {
      throw new Refusal(400, "Invalid Polar delivery.");
    });
    requireThat(identifier(normalized["webhook-id"]), "Invalid Polar delivery.");
    const digest = hash(normalized["webhook-id"]);
    const failure = await store.atomic(async () => {
      const receipt = await store.run("INSERT INTO split_billing_receipts VALUES(?,?) ON CONFLICT DO NOTHING", digest, now());
      requireThat(receipt.changes, "Polar delivery already processed.", 409);
      const id = event.data?.external_id;
      if (!["customer.state_changed","customer.deleted"].includes(event.type) || !identifier(id)) return;
      const w = await store.one("SELECT * FROM workspaces WHERE id=?" + store.lock, id);
      if (!w) return;
      const audit = action => store.run("INSERT INTO workspace_log VALUES(?,?,?,?,?)", randomUUID(), id, "polar", action, now());
      async function revoke(error) {
        await store.run("UPDATE workspaces SET subscription=NULL,plan=NULL,period=NULL,expires=NULL WHERE id=?", id);
        await store.run("DELETE FROM split_entitlements WHERE workspace=?", id);
        await audit(error ? "Could not verify subscription" : "Revoked subscription");
        return error;
      }
      let customer;
      try {
        customer = await api.customers.getStateExternal(id);
      } catch (error) {
        if (error.statusCode === 404) return revoke();
        return revoke(new Refusal(502, "Polar verification unavailable."));
      }
      if (!identifier(customer?.id) || customer.external_id !== id || customer.id !== event.data.id ||
          (w.customer !== null && w.customer !== customer.id)) {
        return revoke(new Refusal(409, "Customer mismatch."));
      }
      const at = now();
      if (customer.deleted_at != null || !Array.isArray(customer.active_subscriptions)) return revoke();
      const grants = customer.active_subscriptions.map(sub => entitlement(customer, sub, at)).filter(Boolean);
      if (grants.length !== 1) return revoke();
      const [grant] = grants;
      if (await store.one("SELECT 1 FROM workspaces WHERE id!=? AND (customer=? OR subscription=?)",
        id, grant.customer, grant.subscription)) return revoke(new Refusal(409, "Subscription mismatch."));
      await store.run(`UPDATE workspaces SET customer=?,subscription=?,plan=?,period=?,expires=?,checkout=NULL WHERE id=?`,
        grant.customer, grant.subscription, grant.plan, grant.period, grant.expires, id);
      await store.run(`INSERT INTO split_entitlements VALUES(?,?,?,?) ON CONFLICT(workspace) DO UPDATE SET
        product=excluded.product,verified=excluded.verified,proof=excluded.proof`,
        id, grant.product, at, proof(grant, grant.product, at));
      await audit("Verified paid subscription");
    });
    if (failure) throw failure;
  }
  return { webhook, verify };
}
