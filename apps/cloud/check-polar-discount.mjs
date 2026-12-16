import { createPolar } from "@polar-sh/sdk/2026-10";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { billing, polarId } from "./billing.mjs";
import { plans } from "./plans.mjs";
import { open } from "./store.mjs";

const [plus] = plans;
const amount = plus.dollars * 100;
const forever = discount => discount?.type === "percentage" && discount.duration === "forever" && discount.basis_points === 10000;
const zero = item => item.currency === "usd" && item.discount_amount === amount && item.net_amount === 0 &&
  item.total_amount === 0 && (item.tax_amount === 0 || item.tax_amount === null);

class CheckFailed extends Error {}

function check(ok, message) {
  if (!ok) throw new CheckFailed(message);
}

async function settle(read) {
  for (let i = 0; i < 15; i++) {
    if (i) await wait(1000);
    const value = await read();
    if (value) return value;
  }
  throw new CheckFailed("Polar did not settle in time.");
}

async function subscriptionFor(api, product, checkout, id) {
  const { items } = await api.subscriptions.list({ external_customer_id: id, product_id: product.id, limit: 2 });
  if (!items.length) return;
  const [sub] = items;
  check(items.length === 1 && polarId(sub.id) && sub.checkout_id === checkout.id && sub.product_id === product.id &&
    polarId(sub.customer_id) && sub.customer?.id === sub.customer_id && sub.customer.external_id === id &&
    sub.customer.organization_id === product.organization_id, "Wrong subscription.");
  return sub;
}

export async function checkDiscount(accessToken, report = console.log) {
  check(/^polar_oat_[\w-]+$/.test(accessToken), "Use a Polar sandbox organization token.");
  const api = createPolar({ accessToken, environment: "sandbox" });
  const store = open(":memory:");
  let product, discount, checkout, id, attempted = false, revokeSent = false;
  const remaining = [];
  try {
    store.db.exec("CREATE TABLE user(id TEXT PRIMARY KEY); INSERT INTO user VALUES('tester')");
    await store.initialize();
    id = (await store.create("Sandbox", "tester")).id;
    const metadata = { carbon_rehearsal: id };
    const name = `Carbon Plus test ${id}`;
    const email = `delivered+${id}@resend.dev`;
    report(`Sandbox run ${id}`);
    const created = await api.products.create({ name, metadata, visibility: "private", recurring_interval: "month",
      recurring_interval_count: 1, prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: amount }] });
    check(polarId(created.id) && created.metadata?.carbon_rehearsal === id && created.name === name, "Unexpected product.");
    product = created;
    const org = product.organization_id;
    const [price] = product.prices;
    check(polarId(org) && product.visibility === "private" && product.recurring_interval === "month" &&
      product.recurring_interval_count === 1 && product.prices.length === 1 && price.amount_type === "fixed" &&
      price.price_currency === "usd" && price.price_amount === amount && polarId(price.id), "Unexpected Plus price.");
    const coupon = await api.discounts.create({ name, metadata, type: "percentage", duration: "forever",
      basis_points: 10000, products: [product.id], max_redemptions: 1, code: randomUUID().replaceAll("-", "") });
    check(polarId(coupon.id) && coupon.organization_id === org && coupon.metadata?.carbon_rehearsal === id, "Unexpected discount.");
    discount = coupon;
    check(forever(discount) && discount.max_redemptions === 1 && discount.products?.length === 1 &&
      discount.products[0].id === product.id, "Expected a single-use 100% forever discount for this product.");

    const client = billing(store, { products: [product.id], api: {
      checkouts: { get: api.checkouts.get, create: fields => api.checkouts.create({ ...fields, metadata,
        customer_email: email, customer_name: "Carbon Tester", discount_id: discount.id }) },
    } }, "http://localhost:4732");
    await client.checkout(id, plus.id);
    const workspace = () => store.access(id, "tester");
    const checkoutId = (await workspace()).checkout;
    check(polarId(checkoutId), "Missing checkout.");
    const matches = c => c.id === checkoutId && c.organization_id === org && c.metadata?.carbon_rehearsal === id &&
      c.external_customer_id === id && c.product_id === product.id && c.product_price_id === price.id &&
      c.products?.length === 1 && c.products[0].id === product.id &&
      c.discount_id === discount.id && c.discount?.id === discount.id && forever(c.discount) && c.amount === amount &&
      c.allow_trial === false && c.allow_discount_codes === false && c.is_free_product_price === false && zero(c) &&
      c.is_payment_required === false && c.is_payment_setup_required === false && c.is_payment_form_required === false;
    checkout = await api.checkouts.get(checkoutId);
    check(matches(checkout) && checkout.status === "open" && checkout.customer_email === email &&
      checkout.customer_id === null && checkout.subscription_id === null && Date.parse(checkout.expires_at) > Date.now() &&
      typeof checkout.client_secret === "string" && /^[\w-]+$/.test(checkout.client_secret) &&
      checkout.url === `https://sandbox.polar.sh/checkout/${checkout.client_secret}`,
      "Refusing to confirm: expected a fresh sandbox checkout with no payment or card setup.");
    check(!store.active(await workspace()), "Checkout alone granted access.");
    report(`Verified Plus at $${plus.dollars}/month, 100% forever, $0 due and no payment method.`);
    attempted = true;
    await api.checkouts.clientConfirm(checkout.client_secret, { customer_email: email, customer_name: "Carbon Tester",
      customer_billing_address: { country: "FR" } });
    const complete = await settle(async () => {
      const c = await api.checkouts.get(checkoutId);
      check(matches(c) && !["expired", "failed"].includes(c.status), "Checkout changed during confirmation.");
      return c.status === "succeeded" && polarId(c.customer_id) && c;
    });
    const sub = await settle(() => subscriptionFor(api, product, checkout, id));
    check(sub.customer_id === complete.customer_id && (complete.subscription_id == null || complete.subscription_id === sub.id) &&
      sub.status === "active" && sub.amount === 0 && sub.currency === "usd" && sub.recurring_interval === "month" &&
      sub.recurring_interval_count === 1 && sub.discount_id === discount.id && sub.discount?.id === discount.id &&
      forever(sub.discount) && sub.prices?.length === 1 && sub.prices[0].id === price.id &&
      sub.prices[0].product_id === product.id && sub.prices[0].price_amount === amount &&
      sub.prices[0].price_currency === "usd" && sub.prices[0].amount_type === "fixed", "Wrong renewal terms.");
    const invoice = await settle(async () => {
      const { items } = await api.orders.list({ checkout_id: checkoutId, subscription_id: sub.id });
      check(items.length <= 1, "More than one order.");
      return items[0]?.status === "paid" && items[0];
    });
    check(invoice.customer_id === sub.customer_id && invoice.product_id === product.id && invoice.checkout_id === checkoutId &&
      invoice.subscription_id === sub.id && invoice.discount_id === discount.id && invoice.subtotal_amount === amount &&
      invoice.items?.length === 1 && invoice.items[0].product_price_id === price.id &&
      zero(invoice) && invoice.due_amount === 0 && invoice.paid === true, "Unexpected invoice.");
    const sandbox = billing(store, { products: [product.id], api: { checkouts: api.checkouts, customers: {
      async getStateExternal(workspaceId) {
        const customer = await api.customers.getStateExternal(workspaceId);
        check(customer.organization_id === org && customer.external_id === id && customer.id === sub.customer_id &&
          customer.active_subscriptions?.length <= 1, "Wrong sandbox customer.");
        const [state] = customer.active_subscriptions;
        if (!state) return customer;
        check(state.id === sub.id && state.product_id === product.id && state.status === "active" &&
          state.discount_id === discount.id && state.amount === sub.amount, "Wrong sandbox customer terms.");
        return { ...customer, active_subscriptions: [{ ...state, amount: sub.prices[0].price_amount }] };
      },
    } } }, "http://localhost:4732");
    await sandbox.sync(id);
    const active = await workspace();
    check(store.active(active)?.id === plus.id && active.subscription === sub.id, "Carbon did not verify Plus.");
    report("Verified a single $0 order. Sandbox sync used the catalog price to identify Plus.");
    revokeSent = true;
    const revoked = await api.subscriptions.revoke(sub.id);
    check(revoked.id === sub.id && revoked.status === "canceled", "Check the sandbox subscription: cancellation not confirmed.");
    attempted = false;
    await settle(async () => {
      await sandbox.sync(id);
      return !store.active(await workspace());
    });
    report("Immediate cancellation removed access.");
  } finally {
    if (attempted) {
      try {
        const sub = await settle(() => subscriptionFor(api, product, checkout, id));
        if (!revokeSent && sub.status !== "canceled") await api.subscriptions.revoke(sub.id);
        if ((await api.subscriptions.get(sub.id)).status !== "canceled") remaining.push("subscription");
      } catch { remaining.push("subscription"); }
    }
    if (discount) {
      try { await api.discounts.delete(discount.id); }
      catch { remaining.push("discount"); }
    }
    if (product) {
      try { check((await api.products.update(product.id, { is_archived: true })).is_archived, "Archive failed."); }
      catch { remaining.push("product"); }
    }
    await store.close();
    check(!remaining.length, `Check the sandbox run for unresolved resources: ${remaining.join(", ")}.`);
  }
  report("Sandbox discount deleted, product archived and temporary database closed.");
}

if (import.meta.main) {
  if (process.env.BOAT_API_KEY || process.env.CARBON_BOAT_POLAR_TOKEN || process.env.POLAR_ACCESS_TOKEN ||
      process.env.DATABASE_URL || process.env.CARBON_SPLIT_DATABASE_URL || process.env.CARBON_SIGNIN_RESEND_KEY) {
    console.error("Run separately from any service, database or provider credentials.");
    process.exitCode = 1;
  } else {
    try { await checkDiscount(process.env.CARBON_SPLIT_SANDBOX_TOKEN); }
    catch (error) {
      const status = Number.isInteger(error.statusCode) ? error.statusCode : "provider unavailable";
      console.error(error instanceof CheckFailed ? error.message : `Sandbox check failed (${status}).`);
      process.exitCode = 1;
    }
  }
}
