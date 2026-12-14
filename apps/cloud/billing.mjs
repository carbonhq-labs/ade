import { createPolar, webhooks } from "@polar-sh/sdk/2026-10";
import { plans, requireThat, Refusal } from "./plans.mjs";
import { now } from "./store.mjs";

export function sandbox(env) {
  const products = plans.map(p => env[`POLAR_${p.id.toUpperCase()}_PRODUCT`]);
  if (!env.POLAR_ACCESS_TOKEN || !env.POLAR_WEBHOOK_SECRET || products.some(id => !id) || new Set(products).size !== plans.length) {
    throw new Error("Configure the Polar sandbox token, webhook secret and three monthly product IDs.");
  }
  return {
    api: createPolar({ accessToken: env.POLAR_ACCESS_TOKEN, environment: "sandbox" }),
    products, secret: env.POLAR_WEBHOOK_SECRET,
  };
}

const seconds = date => Math.floor(Date.parse(date) / 1000);

export function billing(store, { api, products, secret }, url) {
  const requests = new Map();
  async function serialized(id, action) {
    if (store.postgres) {
      return store.atomic(async () => {
        const w = await store.one("SELECT * FROM workspaces WHERE id=? FOR UPDATE", id);
        requireThat(w, "Workspace no longer exists.", 404);
        return action(w);
      });
    }
    const prev = requests.get(id);
    const work = (async () => {
      await prev?.catch(() => {});
      const w = await store.one("SELECT * FROM workspaces WHERE id=?", id);
      requireThat(w, "Workspace no longer exists.", 404);
      return action(w);
    })();
    requests.set(id, work);
    try { return await work; }
    finally { if (requests.get(id) === work) requests.delete(id); }
  }
  function checkout(id, selection) {
    const index = plans.findIndex(p => p.id === selection);
    requireThat(index >= 0, "Choose a plan.");
    return serialized(id, async w => {
      requireThat(!w.subscription, "Manage your existing subscription in Polar.", 409);
      let result;
      if (w.checkout) {
        const existing = await api.checkouts.get(w.checkout);
        if (existing.status === "open") {
          result = existing.product_id === products[index] ? existing :
            await api.checkouts.update(w.checkout, { product_id: products[index] });
        } else {
          requireThat(["failed", "expired"].includes(existing.status), "Payment pending. Refresh your workspace.", 409);
        }
      }
      result ??= await api.checkouts.create({
        products: [products[index], ...products.filter(id => id !== products[index])],
        external_customer_id: id, allow_trial: false, allow_discount_codes: false,
        success_url: url + "/return", return_url: url + "/return", currency: "usd",
      });
      requireThat(result.product_id === products[index] && result.amount === plans[index].dollars * 100 && result.currency === "usd", "Polar price mismatch.", 502);
      await store.run("UPDATE workspaces SET checkout=? WHERE id=?",
        result.id, id);
      return { url: result.url };
    });
  }
  async function portal(w) {
    requireThat(w.customer, "Complete checkout first.");
    const session = await api.customerSessions.create({ customer_id: w.customer, return_url: url + "/return" });
    return { url: session.customer_portal_url };
  }
  async function webhook(body, headers) {
    const event = await webhooks.validateEvent(body, headers, secret).catch(() => {
      throw new Refusal(400, "Invalid Polar delivery.");
    });
    if (event.type !== "customer.state_changed" || !event.data?.external_id) return;
    const id = event.data.external_id;
    if (await store.one("SELECT id FROM workspaces WHERE id=?", id)) await serialized(id, w => reconcile(w, event.data.id));
  }
  function sync(id) {
    return serialized(id, async w => {
      if (w.checkout) {
        const checkout = await api.checkouts.get(w.checkout);
        if (checkout.status !== "succeeded") return;
        requireThat(checkout.external_customer_id === id && checkout.customer_id, "Checkout mismatch.", 409);
        await reconcile(w, checkout.customer_id);
      } else if (w.customer) {
        await reconcile(w, w.customer);
      }
    });
  }
  // Refetch under the same lock as checkout so replayed deliveries can't restore old access.
  async function reconcile(w, customerId) {
    const id = w.id;
    const customer = await api.customers.getStateExternal(id);
    requireThat(customer.external_id === id && customer.id === customerId &&
      (!w.customer || w.customer === customer.id), "Customer mismatch.", 409);
    const sub = customer.active_subscriptions.find(s => s.status === "active" &&
      products.includes(s.product_id) && s.currency === "usd" && s.recurring_interval === "month" &&
      s.amount === plans[products.indexOf(s.product_id)].dollars * 100 && seconds(s.current_period_end) > now() &&
      seconds(s.current_period_start) <= now());
    if (!sub) {
      await store.run("UPDATE workspaces SET plan=NULL,subscription=NULL,expires=NULL WHERE id=?", id);
      return;
    }
    await store.run(`UPDATE workspaces SET customer=?,subscription=?,plan=?,period=?,expires=?,
      checkout=NULL WHERE id=?`, customer.id, sub.id,
      plans[products.indexOf(sub.product_id)].id, seconds(sub.current_period_start), seconds(sub.current_period_end), id);
  }
  function remove(id, cleanup) {
    return serialized(id, async w => {
      requireThat(!w.subscription && !store.active(w), "Cancel billing and wait for your plan to end first.", 409);
      if (w.checkout) {
        const checkout = await api.checkouts.get(w.checkout);
        requireThat(["failed", "expired"].includes(checkout.status), "Wait for the open checkout to expire or finish.", 409);
      }
      if (w.customer) {
        const customer = await api.customers.getStateExternal(id);
        requireThat(customer.id === w.customer && customer.external_id === id && !customer.active_subscriptions.length,
          "Check your subscription before deleting this workspace.", 409);
      }
      await cleanup();
    });
  }
  return { checkout, portal, webhook, sync, remove };
}
