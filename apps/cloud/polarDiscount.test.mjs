import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { checkDiscount } from "./check-polar-discount.mjs";
import { liveCheckout, liveSubscription } from "./billing.mjs";
import { boatPolarFixture } from "./boatPolarFixture.mjs";
import { secret } from "./store.mjs";

function sandbox(t, change = {}) {
  const token = "polar_oat_" + secret();
  const org = randomUUID(), customer = randomUUID(), subscription = randomUUID();
  const calls = [], messages = [];
  let product, discount, checkout, sub;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { origin, pathname, searchParams } = new URL(url);
    assert.equal(origin, "https://sandbox-api.polar.sh");
    assert.equal(init.headers.get("Polar-Version"), "2026-10");
    assert.equal(init.headers.get("Authorization"), "Bearer " + token);
    const body = init.body && JSON.parse(init.body);
    const key = init.method + " " + pathname;
    calls.push(key);
    switch (key) {
      case "POST /v1/products/":
        assert.equal(body.visibility, "private");
        assert.equal(body.prices[0].price_amount, 1500);
        product = { ...body, id: randomUUID(), organization_id: org, prices: [{ ...body.prices[0], id: randomUUID() }] };
        product.prices[0].product_id = product.id;
        if (change.lostCreate === "product") throw new Error("Lost product response");
        return Response.json(product);
      case "GET /v1/products/":
        assert.equal(searchParams.get("query"), product.name);
        return Response.json({ items: [product] });
      case "POST /v1/discounts/":
        assert.deepEqual(body.products, [product.id]);
        assert.equal(body.max_redemptions, 1);
        assert.equal(body.basis_points, 10000);
        assert.equal(body.duration, "forever");
        discount = { ...body, id: randomUUID(), organization_id: org, products: [product], ...change.discount };
        if (change.lostCreate === "discount") throw new Error("Lost discount response");
        return Response.json(discount);
      case "GET /v1/discounts/":
        assert.equal(searchParams.get("query"), discount.name);
        return Response.json({ items: [discount], pagination: { total_count: change.duplicate ? 2 : 1 } });
      case "POST /v1/checkouts/": {
        assert.deepEqual(body.products, [product.id]);
        assert.equal(body.discount_id, discount.id);
        assert.equal(body.allow_discount_codes, false);
        assert.equal(body.allow_trial, false);
        const key = "polar_c_" + secret();
        checkout = { ...body, id: randomUUID(), status: "open", client_secret: key, url: "https://sandbox.polar.sh/checkout/" + key,
          organization_id: org, customer_id: null, subscription_id: null, product_id: product.id, products: [product], discount,
          product_price_id: product.prices[0].id,
          amount: 1500, net_amount: 0, tax_amount: 0, discount_amount: 1500, total_amount: 0, is_free_product_price: false,
          is_payment_required: false, is_payment_form_required: false, is_payment_setup_required: false,
          expires_at: new Date(Date.now() + 60000).toISOString(), ...change.checkout };
        return Response.json(checkout);
      }
      case `GET /v1/checkouts/${checkout?.id}`:
        if (calls.filter(c => c === key).length === 3) return Response.json({ ...checkout, ...change.syncCheckout });
        return Response.json(checkout);
      case `POST /v1/checkouts/client/${checkout?.client_secret}/confirm`:
        assert.deepEqual(Object.keys(body).sort(), ["customer_billing_address", "customer_email", "customer_name"]);
        assert.equal(body.customer_email, `delivered+${checkout.external_customer_id}@resend.dev`);
        Object.assign(checkout, { status: "succeeded", customer_id: customer, ...change.complete });
        sub = { id: subscription, checkout_id: checkout.id, customer_id: customer, product_id: product.id,
          customer: { id: customer, external_id: checkout.external_customer_id, organization_id: org },
          discount, discount_id: discount.id, amount: 0, prices: product.prices, currency: "usd", recurring_interval: "month",
          recurring_interval_count: 1, status: "active", current_period_start: new Date(Date.now() - 1000).toISOString(),
          current_period_end: new Date(Date.now() + 30 * 86400000).toISOString(), ...change.subscription };
        if (change.lost) throw new Error("Response lost");
        return Response.json(checkout);
      case "GET /v1/subscriptions/":
        assert.equal(searchParams.get("external_customer_id"), checkout.external_customer_id);
        assert.equal(searchParams.get("product_id"), product.id);
        return Response.json({ items: [sub] });
      case "GET /v1/orders/":
        assert.equal(searchParams.get("checkout_id"), checkout.id);
        assert.equal(searchParams.get("subscription_id"), subscription);
        return Response.json({ items: [{ status: "paid", paid: true, items: [{ product_price_id: product.prices[0].id }],
          currency: "usd", checkout_id: checkout.id, subscription_id: subscription,
          product_id: product.id, customer_id: customer, discount_id: discount.id, subtotal_amount: 1500, discount_amount: 1500,
          net_amount: 0, tax_amount: 0, total_amount: 0, due_amount: 0, ...change.invoice }] });
      case `GET /v1/customers/external/${checkout?.external_customer_id}/state`:
        if (sub.status === "canceled" && change.stale) {
          return Response.json({ ...sub.customer, active_subscriptions: [{ ...sub, status: "active", currency: null }] });
        }
        if (change.lag && calls.filter(c => c === key).length === 2) {
          return Response.json({ ...sub.customer, active_subscriptions: [{ ...sub, status: "active", current_period_end: sub.current_period_start }] });
        }
        return Response.json({ ...sub.customer, active_subscriptions: sub.status === "active" ? [{ ...sub, ...change.state }] : [] });
      case `DELETE /v1/subscriptions/${subscription}`:
        if (change.refused) return Response.json({}, { status: 403 });
        sub.status = "canceled";
        return Response.json(sub);
      case `GET /v1/subscriptions/${subscription}`:
        return Response.json(sub);
      case `DELETE /v1/discounts/${discount?.id}`:
        return new Response(null, { status: 204 });
      case `PATCH /v1/products/${product?.id}`:
        assert.deepEqual(body, { is_archived: true });
        return Response.json({ ...product, ...body });
      default: assert.fail("Unexpected Polar request");
    }
  });
  return { run: () => checkDiscount(token, line => messages.push(line)), calls, messages,
    get checkout() { return checkout; }, get sub() { return sub; } };
}

test("the sandbox SDK confirms a cardless $0 order, Carbon syncs Plus and loses access on cancellation", async t => {
  const f = sandbox(t);
  await f.run();
  assert.equal(f.calls.filter(c => c.endsWith("/confirm")).length, 1);
  assert.equal(f.calls.filter(c => c.endsWith("/state")).length, 2);
  assert.equal(f.sub.status, "canceled");
  assert(!f.messages.join(" ").includes(f.checkout.client_secret));
  assert(!f.messages.join(" ").includes(f.checkout.discount.code));
});

test("the hosted checkout and subscription still reject a sandbox-style 100% discount", async () => {
  const polar = boatPolarFixture();
  const id = randomUUID();
  const checkout = await polar.api.checkouts.create({ products: polar.products, currency: "usd", allow_trial: false,
    allow_discount_codes: false, external_customer_id: id });
  polar.pay(id);
  const customer = polar.customers.get(id);
  const [state] = customer.active_subscriptions;
  const sub = polar.subscriptions.get(state.id);
  assert(liveCheckout(checkout, polar));
  assert(liveSubscription(sub, customer, state, polar));
  const discount_id = randomUUID();
  assert.equal(liveCheckout({ ...checkout, discount_id, discount_amount: checkout.amount, net_amount: 0 }, polar), false);
  assert.equal(liveSubscription({ ...sub, discount_id }, customer, { ...state, discount_id }, polar), false);
});

for (const [reason, change] of Object.entries({
  "one invoice only": { discount: { duration: "once" } },
  "partial discount": { discount: { basis_points: 9999 } },
  "another product": { discount: { products: [{ id: randomUUID() }] } },
  "live destination": { checkout: { url: "https://polar.sh/checkout/test" } },
  "card setup": { checkout: { is_payment_setup_required: true } },
  "payment form": { checkout: { is_payment_form_required: true } },
  "amount due": { checkout: { total_amount: 1 } },
  "replaced discount": { checkout: { discount_id: randomUUID() } },
  "existing customer": { checkout: { customer_id: randomUUID() } },
})) {
  test(`refuses confirmation and retires test resources: ${reason}`, async t => {
    const f = sandbox(t, change);
    await assert.rejects(f.run(), /Refusing to confirm|100% forever discount/);
    assert(!f.calls.some(c => c.endsWith("/confirm")));
    assert(f.calls.at(-2).startsWith("DELETE /v1/discounts/"));
    assert(f.calls.at(-1).startsWith("PATCH /v1/products/"));
  });
}

for (const [reason, change] of Object.entries({
  "unexpected balance": { invoice: { due_amount: 1 } },
  "wrong invoice line": { invoice: { items: [{ product_price_id: randomUUID() }] } },
  "wrong catalog price": { subscription: { prices: [{ price_amount: 1 }] } },
  "nonzero recurring amount": { subscription: { amount: 1500 } },
  "customer state mismatch": { state: { discount_id: null } },
  "missing renewal discount": { subscription: { discount_id: null } },
  "discount removed during confirmation": { complete: { discount_id: null } },
  "lost confirmation response": { lost: true },
})) {
  test(`revokes the matched subscription: ${reason}`, async t => {
    const f = sandbox(t, change);
    await assert.rejects(f.run());
    assert.equal(f.sub.status, "canceled");
    assert.equal(f.calls.filter(c => c.endsWith("/confirm")).length, 1);
  });
}

test("a refused cancellation is reported and not repeated", async t => {
  const f = sandbox(t, { refused: true });
  await assert.rejects(f.run(), /unresolved resources: subscription/);
  assert.equal(f.calls.filter(c => c.startsWith("DELETE /v1/subscriptions/")).length, 1);
});

test("a foreign subscription cannot be revoked by the drill", async t => {
  const f = sandbox(t, { subscription: { checkout_id: randomUUID() } });
  await assert.rejects(f.run(), /unresolved resources: subscription/);
  assert(!f.calls.some(c => c.startsWith("DELETE /v1/subscriptions/")));
});

for (const field of ["customer_id", "subscription_id"]) {
  test(`cleanup refuses a subscription that contradicts the completed checkout's ${field}`, async t => {
    const f = sandbox(t, { complete: { [field]: randomUUID() } });
    await assert.rejects(f.run(), /subscription/i);
    assert(!f.calls.some(c => c.startsWith("DELETE /v1/subscriptions/")));
  });
}

test("the checkout must still match when Carbon syncs it", async t => {
  const f = sandbox(t, { syncCheckout: { discount_id: null } });
  await assert.rejects(f.run(), /checkout/i);
  assert.equal(f.sub.status, "canceled");
  assert(!f.messages.some(m => m.includes("Verified a single")));
});

test("a conflicting subscription at sync stops cleanup from revoking either one", async t => {
  const f = sandbox(t, { syncCheckout: { subscription_id: randomUUID() } });
  await assert.rejects(f.run(), /unresolved resources: subscription/);
  assert(!f.calls.some(c => c.startsWith("DELETE /v1/subscriptions/")));
});

test("a malformed active subscription does not prove cancellation", async t => {
  const f = sandbox(t, { stale: true });
  await assert.rejects(f.run(), /customer terms/i);
  assert(!f.messages.includes("Immediate cancellation removed access."));
});

test("an expired local plan does not prove removal from Polar customer state", async t => {
  const f = sandbox(t, { lag: true });
  await f.run();
  assert.equal(f.calls.filter(c => c.endsWith("/state")).length, 3);
});

for (const kind of ["product", "discount"]) {
  test(`a lost ${kind} creation response only recovers the resource for cleanup`, async t => {
    const f = sandbox(t, { lostCreate: kind });
    await assert.rejects(f.run());
    assert.equal(f.calls.filter(c => c === `POST /v1/${kind}s/`).length, 1);
    assert(!f.calls.includes("POST /v1/checkouts/"));
    assert(f.calls.some(c => c.startsWith("PATCH /v1/products/")));
    if (kind === "discount") assert(f.calls.some(c => c.startsWith("DELETE /v1/discounts/")));
  });
}

for (const [label, change] of Object.entries({ ambiguous: { duplicate: true }, unrelated: { discount: { metadata: {} } } })) {
  test(`a lost reply never deletes an ${label} discount`, async t => {
    const f = sandbox(t, { lostCreate: "discount", ...change });
    await assert.rejects(f.run(), /discount/i);
    assert(!f.calls.some(c => c.startsWith("DELETE /v1/discounts/")));
  });
}
