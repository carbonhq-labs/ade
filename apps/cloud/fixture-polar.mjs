import { createHmac, randomUUID } from "node:crypto";
import { secret, now } from "./store.mjs";
import { plans, requireThat } from "./plans.mjs";

export function fixturePolar(url) {
  const key = secret();
  const checkouts = new Map();
  const customers = new Map();
  const portals = new Map();
  const products = plans.map(p => "test-" + p.id);
  const api = {
    checkouts: {
      async create({ external_customer_id: id, products: [product] }) {
        const checkout = randomUUID();
        const item = { id: checkout, url: url + "/fixture/" + checkout, external_customer_id: id, customer_id: id, product_id: product, status: "open",
          currency: "usd", amount: plans[products.indexOf(product)].dollars * 100, expires_at: new Date(Date.now() + 3600000).toISOString() };
        checkouts.set(checkout, item);
        return item;
      },
      async get(id) { return checkouts.get(id); },
      async update(id, { product_id }) {
        return Object.assign(checkouts.get(id), { product_id, amount: plans[products.indexOf(product_id)].dollars * 100 });
      },
    },
    customers: { async getStateExternal(id) { return customers.get(id); } },
    customerSessions: { async create({ customer_id }) {
      const portal = randomUUID();
      portals.set(portal, customer_id);
      return { customer_portal_url: url + "/fixture/" + portal };
    } },
  };
  function signed(customer) {
    const id = randomUUID();
    const ts = String(now());
    const body = JSON.stringify({ type: "customer.state_changed", data: customer });
    const signature = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
    return { body, headers: { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": "v1," + signature } };
  }
  async function demo(req, res, deliver) {
    const token = req.url.split("/").at(-1);
    const order = checkouts.get(token);
    const id = order?.external_customer_id ?? portals.get(token);
    requireThat(id, "Invalid checkout.", 404);
    const plan = order && plans[products.indexOf(order.product_id)];
    if (req.method === "GET") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Content-Security-Policy", "default-src 'none'; form-action 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'");
      return res.end(`<!doctype html><title>Carbon test billing</title><main style="font:16px system-ui;margin:16vh auto;max-width:390px">
        <p>Carbon · Local billing test</p><h1>${plan ? plan.name : "Manage your plan"}</h1>
        <p>${plan ? "$" + plan.dollars + " per workspace, monthly" : "Cancel immediately to test loss of access."}</p>
        <p>No money moves. This checkout simulates Polar.</p><form method="post"><button style="padding:10px 18px;border-radius:9999px;font:inherit">
        ${plan ? "Confirm test subscription" : "Cancel test subscription"}</button></form></main>`);
    }
    requireThat(req.method === "POST" && (!order || order.status === "open"), "Checkout closed.", 409);
    const active_subscriptions = order ? [{
      id: randomUUID(), product_id: order.product_id, amount: order.amount, currency: "usd", status: "active",
      recurring_interval: "month", current_period_start: new Date().toISOString(),
      current_period_end: new Date(Date.now() + 30 * 86400000).toISOString(),
    }] : [];
    const customer = { id, external_id: id, active_subscriptions };
    customers.set(id, customer);
    const event = signed(customer);
    await deliver(event.body, event.headers);
    if (order) order.status = "succeeded";
    portals.delete(token);
    res.end("Test billing updated. Return to Carbon.");
  }
  return { api, products, secret: key, demo, signed, customers };
}
