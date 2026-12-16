import { createHmac, randomUUID } from "node:crypto";
import { now, plans } from "./plans.mjs";
import { secret } from "./store.mjs";

const date = seconds => new Date((now() + seconds) * 1000).toISOString();

export function boatPolarFixture(products = plans.map(() => randomUUID()), organizationId = randomUUID()) {
  const key = secret();
  const catalog = products.map((id, index) => ({
    id, organization_id: organizationId, is_archived: false, is_recurring: true, recurring_interval: "month",
    recurring_interval_count: 1, prices: [{ id: randomUUID(), product_id: id, source: "catalog", is_archived: false,
      amount_type: "fixed", price_currency: "usd", price_amount: plans[index].dollars * 100 }],
  }));
  const checkouts = new Map(), customers = new Map(), subscriptions = new Map();
  function select(order, id) {
    const product = catalog.find(p => p.id === id);
    const [price] = product.prices;
    return Object.assign(order, { product_id: id, product, product_price: price, product_price_id: price.id,
      amount: price.price_amount, net_amount: price.price_amount, total_amount: price.price_amount,
      tax_behavior: null, tax_amount: null });
  }
  const api = {
    checkouts: {
      async create(fields) {
        const token = "polar_c_" + secret();
        const order = select({ ...fields, id: randomUUID(), organization_id: organizationId, products: catalog,
          customer_id: customers.get(fields.external_customer_id)?.id ?? null, subscription_id: null,
          status: "open", is_payment_required: true, is_free_product_price: false,
          discount_amount: 0, discount_id: null, expires_at: date(3600),
          url: "https://polar.sh/checkout/" + token, client_secret: token }, fields.products[0]);
        checkouts.set(order.id, order);
        return order;
      },
      async get(id) { return checkouts.get(id); },
      async update(id, fields) { return select(checkouts.get(id), fields.product_id); },
    },
    customers: { async getStateExternal(id) { return customers.get(id); } },
    subscriptions: { async get(id) { return subscriptions.get(id); } },
    customerSessions: { async create({ customer_id, return_url }) {
      const customer = [...customers.values()].find(c => c.id === customer_id);
      const token = "polar_cst_" + secret();
      return { customer_id, customer, return_url, token, expires_at: date(3600),
        customer_portal_url: "https://polar.sh/team/portal?customer_session_token=" + token };
    } },
  };
  function signed(workspace, type = "customer.state_changed") {
    const id = randomUUID(), ts = String(now());
    const body = JSON.stringify({ type, data: customers.get(workspace) });
    const signature = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
    return { body, headers: { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": "v1," + signature } };
  }
  function pay(workspace) {
    const order = [...checkouts.values()].find(o => o.external_customer_id === workspace && o.status === "open");
    const customer = { id: order.customer_id ?? randomUUID(), external_id: workspace, organization_id: organizationId, deleted_at: null };
    const state = { id: randomUUID(), status: "active", product_id: order.product_id, amount: order.amount, currency: "usd",
      recurring_interval: "month", current_period_start: date(-60), current_period_end: date(30 * 86400),
      ends_at: null, discount_id: null };
    subscriptions.set(state.id, { ...state, customer_id: customer.id, customer, checkout_id: order.id,
      recurring_interval_count: 1, product: order.product, prices: order.product.prices, ended_at: null, paused_at: null });
    customers.set(workspace, { ...customer, active_subscriptions: [state] });
    const net = Math.round(order.amount / 1.2);
    Object.assign(order, { status: "succeeded", customer_id: customer.id, is_payment_required: false,
      tax_behavior: "inclusive", tax_amount: order.amount - net, net_amount: net });
    return signed(workspace);
  }
  return { products, organizationId, api, live: true, secret: key, checkouts, customers, subscriptions, pay, signed };
}
