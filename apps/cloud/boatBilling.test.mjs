import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { test } from "node:test";
import { livePolar } from "./billing.mjs";
import { boatPolarFixture } from "./boatPolarFixture.mjs";
import { now, plans, Refusal } from "./plans.mjs";
import { DuplicateDelivery, splitBilling, splitBillingSchema } from "./splitBilling.mjs";
import { checkoutSchema, splitCheckout } from "./splitCheckout.mjs";
import { hash, open, secret } from "./store.mjs";

const url = "https://cloud.example.test";
const refused = status => error => error instanceof Refusal && error.status === status;
const duplicate = error => error instanceof DuplicateDelivery && error.committed === true;
const halfDay = 12 * 3600_000;

async function fixture(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 1, 1) });
  const store = open(":memory:");
  t.after(() => store.close());
  await store.exec(`CREATE TABLE "user"(id TEXT PRIMARY KEY,"emailVerified" INTEGER);
    INSERT INTO "user" VALUES('owner',1);`);
  await store.initialize();
  await store.exec(splitBillingSchema + checkoutSchema);
  const { id } = await store.create("Cloud", "owner");
  const polar = boatPolarFixture();
  const pair = generateKeyPairSync("ed25519");
  const publicKey = pair.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  const keys = { publicKey, privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64") };
  const binding = hash("hosted");
  await store.exec("CREATE TABLE split_manifest(id INTEGER PRIMARY KEY,binding TEXT)");
  await store.run("INSERT INTO split_manifest VALUES(1,?)", binding);
  const reader = { products: polar.products };
  const hosted = splitBilling(store, polar, keys, binding);
  const worker = splitBilling(store, reader, { publicKey }, binding);
  const config = { profile: "boat", url, billingUrl: url, role: "billing", polar };
  const billing = splitCheckout(store, config);
  const api = splitCheckout(store, { ...config, role: "api", polar: reader });
  const ticket = async (plan = "plus") => {
    const link = plan === "portal" ? await api.issue("portal", id, "owner") : await api.issue("checkout", id, "owner", plan);
    assert(link.url.startsWith(url + "/handoff/"));
    return link.url.split("/").at(-1);
  };
  const workspace = () => store.one("SELECT * FROM workspaces WHERE id=?", id);
  const send = ({ body, headers } = polar.signed(id)) => hosted.webhook(body, headers);
  const visit = async plan => billing.redeem(await ticket(plan));
  return { store, polar, reader, keys, binding, config, id, hosted, worker, api, billing, ticket, workspace, send, visit };
}

async function paidWorkspace(t) {
  const f = await fixture(t);
  const { id, polar, send, store, workspace, visit } = f;
  await visit();
  polar.pay(id);
  const customer = polar.customers.get(id);
  const [state] = customer.active_subscriptions;
  const sub = polar.subscriptions.get(state.id);
  const checkout = polar.checkouts.get(sub.checkout_id);
  function update(fields) {
    Object.assign(state, fields);
    Object.assign(sub, fields);
    customer.active_subscriptions = state.status === "active" ? [state] : [];
  }
  function changePlan(index) {
    const product = structuredClone(checkout.products.find(p => p.id === polar.products[index]));
    Object.assign(sub, { product, prices: product.prices });
    update({ product_id: product.id, amount: product.prices[0].price_amount });
  }
  function cycle() {
    t.mock.timers.setTime(Date.parse(sub.current_period_end));
    const end = new Date();
    end.setUTCMonth(end.getUTCMonth() + 1);
    update({ current_period_start: sub.current_period_end, current_period_end: end.toISOString() });
  }
  async function useMinutes() {
    const { period } = await workspace();
    await store.run(`INSERT INTO usage(workspace,period,started,"end",weight) VALUES(?,?,?,?,2)`,
      id, period, now() - 60, now() + 60);
  }
  update({ current_period_start: new Date().toISOString(), current_period_end: "2026-03-01T00:00:00.000Z",
    metadata: { ...checkout.metadata }, cancel_at_period_end: false, canceled_at: null });
  await send();
  t.mock.timers.tick(60_000);
  await useMinutes();
  return { ...f, sub, checkout, update, changePlan, cycle, useMinutes };
}

test("a paid plan changes in place, retaining usage until the new period starts", async t => {
  const { worker, store, workspace, send, polar, id, sub, checkout, changePlan, cycle } = await paidWorkspace(t);
  const initial = await workspace();
  const beforeUpgrade = polar.signed(id);
  assert.equal(await worker.verify(initial), plans[0]);
  changePlan(2);
  const upgraded = polar.signed(id);
  await send(upgraded);
  const max = await workspace();
  assert.equal(await worker.verify(max), plans[2]);
  assert.equal(max.period, initial.period);
  assert.equal(max.subscription, initial.subscription);
  assert.equal(sub.checkout_id, checkout.id);
  assert.equal(checkout.product_id, polar.products[0]);
  await assert.rejects(worker.verify(initial), refused(402));
  await assert.rejects(send(upgraded), duplicate);
  await send(beforeUpgrade);
  assert.equal(await worker.verify(max), plans[2]);
  assert.deepEqual(await store.allowance(max), { used: 120, reserved: 240 });

  changePlan(1);
  await send();
  const pro = await workspace();
  assert.equal(await worker.verify(pro), plans[1]);
  await assert.rejects(worker.verify(max), refused(402));
  assert.deepEqual(await store.allowance(pro), { used: 120, reserved: 240 });
  sub.pending_update = { id: randomUUID(), product_id: polar.products[0], applies_at: sub.current_period_end };
  await send();
  assert.equal(await worker.verify(await workspace()), plans[1]);
  cycle();
  await assert.rejects(worker.verify(pro), refused(402));
  changePlan(0);
  sub.pending_update = null;
  const renewed = polar.signed(id);
  await send(renewed);
  await assert.rejects(send(renewed), duplicate);
  const plus = await workspace();
  assert.equal(await worker.verify(plus), plans[0]);
  assert.equal(plus.period, pro.expires);
  assert.equal(plus.expires, Date.UTC(2026, 3, 1) / 1000);
  assert.deepEqual(await store.allowance(plus), { used: 0, reserved: 0 });
  assert.deepEqual(await store.allowance(pro), { used: 240, reserved: 240 });
});

test("failed renewal removes the proof, and payment recovery does not reset usage twice", async t => {
  const { worker, store, workspace, send, polar, id, sub, update, cycle, useMinutes, visit, checkout, binding } = await paidWorkspace(t);
  cycle();
  await send();
  const renewed = await workspace();
  assert.equal(await worker.verify(renewed), plans[0]);
  assert.deepEqual(await store.allowance(renewed), { used: 0, reserved: 0 });
  t.mock.timers.tick(60_000);
  await useMinutes();
  const beforeFailure = polar.signed(id);
  sub.past_due_at = new Date().toISOString();
  update({ status: "past_due" });
  const failure = polar.signed(id);
  await send(failure);
  await assert.rejects(send(failure), duplicate);
  await send(beforeFailure);
  await assert.rejects(worker.verify(renewed), refused(402));
  assert.equal((await workspace()).plan, null);
  assert.equal(await store.one("SELECT * FROM split_entitlements WHERE workspace=?", id), undefined);
  assert.match(await visit("portal"), /^https:\/\/polar\.sh\/team\/portal\?/);
  t.mock.timers.tick(4 * halfDay);
  sub.past_due_at = null;
  update({ status: "active" });
  checkout.metadata.carbon_binding = hash("other");
  await assert.rejects(send(), refused(409));
  checkout.metadata.carbon_binding = binding;
  checkout.discount_id = randomUUID();
  await assert.rejects(send(), refused(409));
  checkout.discount_id = null;
  update({ discount_id: randomUUID() });
  await assert.rejects(send(), refused(409));
  await assert.rejects(worker.verify(await workspace()), refused(402));
  update({ discount_id: null });
  const recovery = polar.signed(id);
  await send(recovery);
  await assert.rejects(send(recovery), duplicate);
  const restored = await workspace();
  assert.equal(await worker.verify(restored), plans[0]);
  assert.equal(restored.period, renewed.period);
  assert.equal(restored.subscription, renewed.subscription);
  assert.deepEqual(await store.allowance(restored), { used: 240, reserved: 240 });
});

async function suspendedUpgrade(t) {
  const f = await paidWorkspace(t);
  const { worker, workspace, send, update, changePlan, cycle, sub } = f;
  changePlan(1);
  await send();
  const pro = await workspace();
  assert.equal(await worker.verify(pro), plans[1]);
  cycle();
  sub.past_due_at = new Date().toISOString();
  update({ status: "past_due" });
  await send();
  await assert.rejects(worker.verify(await workspace()), refused(402));
  return { ...f, pro };
}

test("without the proof, an original Plus checkout alone cannot authorize recovery on Pro", async t => {
  const { store, id, worker, workspace, send, update, changePlan } = await suspendedUpgrade(t);
  await store.run("DELETE FROM split_billing_retries WHERE workspace=? AND attempt=0", id);
  update({ status: "active" });
  await assert.rejects(send(), { status: 409, message: "Checkout mismatch." });
  await assert.rejects(worker.verify(await workspace()), refused(402));
  changePlan(0);
  await send();
  assert.equal(await worker.verify(await workspace()), plans[0]);
});

test("only fresh verification of the changed plan and its original purchase restores access", async t => {
  const { store, id, polar, worker, hosted, workspace, send, sub, update, pro } = await suspendedUpgrade(t);
  await send();
  t.mock.timers.tick(4 * halfDay);
  const late = polar.signed(id);
  sub.past_due_at = null;
  update({ status: "active" });
  const reads = t.mock.method(polar.api.checkouts, "get");
  assert.equal(await hosted.refresh(), 0);
  assert.equal(reads.mock.callCount(), 0);
  await assert.rejects(worker.verify(pro), refused(402));
  assert.equal(await store.one("SELECT * FROM split_entitlements WHERE workspace=?", id), undefined);
  const recovery = polar.signed(id);
  await send(recovery);
  assert.equal(reads.mock.calls[0].arguments[0], sub.checkout_id);
  await assert.rejects(send(recovery), duplicate);
  await send(late);
  const restored = await workspace();
  assert.equal(await worker.verify(restored), plans[1]);
  assert.equal(restored.period, pro.expires);
  assert.equal(restored.subscription, pro.subscription);
  assert.deepEqual(await store.allowance(restored), { used: 0, reserved: 0 });
  assert.equal(await store.one("SELECT * FROM split_billing_retries WHERE workspace=? AND attempt>0", id), undefined);
});

test("a transient lookup followed by past due keeps only the original purchase, not a scheduled retry", async t => {
  const { id, store, send, worker, hosted, polar, workspace, changePlan, cycle, update } = await paidWorkspace(t);
  changePlan(1);
  await send();
  const pro = await workspace();
  cycle();
  const read = t.mock.method(polar.api.customers, "getStateExternal", async () => { throw new Error("offline"); });
  await assert.rejects(send(), refused(502));
  read.mock.restore();
  const retry = () => store.one("SELECT * FROM split_billing_retries WHERE workspace=?", id);
  assert.equal((await retry()).attempt, 1);
  update({ status: "past_due" });
  t.mock.timers.tick(60_000);
  assert.equal(await hosted.refresh(), 1);
  assert.equal((await retry()).attempt, 0);
  await assert.rejects(worker.verify(pro), refused(402));
  update({ status: "active" });
  t.mock.timers.tick(4 * halfDay);
  assert.equal(await hosted.refresh(), 0);
  await assert.rejects(worker.verify(await workspace()), refused(402));
  await send();
  assert.equal(await worker.verify(await workspace()), plans[1]);
});

test("expiry just before Polar rolls the period forward keeps the changed plan recoverable", async t => {
  const { hosted, worker, workspace, send, changePlan, cycle } = await paidWorkspace(t);
  changePlan(1);
  await send();
  const pro = await workspace();
  t.mock.timers.setTime(pro.expires * 1000);
  assert.equal(await hosted.refresh(), 1);
  await assert.rejects(worker.verify(await workspace()), refused(402));
  cycle();
  await send();
  assert.equal(await worker.verify(await workspace()), plans[1]);
});

test("exhausted lookup retries retain only the signed origin, and a recovery delivery can retry", async t => {
  const { hosted, worker, workspace, send, polar, id, changePlan, cycle } = await paidWorkspace(t);
  changePlan(1);
  await send();
  cycle();
  const failure = async () => { throw new Error("offline"); };
  const customer = t.mock.method(polar.api.customers, "getStateExternal", failure);
  await assert.rejects(send(), refused(502));
  for (const delay of [60, 300, 900, 3600]) {
    t.mock.timers.tick(delay * 1000);
    assert.equal(await hosted.refresh(), 1);
  }
  customer.mock.restore();
  t.mock.timers.tick(halfDay);
  assert.equal(await hosted.refresh(), 0);
  const delivery = polar.signed(id);
  const checkout = t.mock.method(polar.api.checkouts, "get", failure);
  await assert.rejects(send(delivery), refused(502));
  await assert.rejects(worker.verify(await workspace()), refused(402));
  checkout.mock.restore();
  await send(delivery);
  await assert.rejects(send(delivery), duplicate);
  assert.equal(await worker.verify(await workspace()), plans[1]);
});

test("cancellation between provider reads suspends the changed plan until both reads agree", async t => {
  const { worker, workspace, send, sub, update, changePlan, hosted } = await paidWorkspace(t);
  changePlan(1);
  await send();
  sub.ends_at = sub.current_period_end;
  await assert.rejects(send(), refused(409));
  await assert.rejects(worker.verify(await workspace()), refused(402));
  t.mock.timers.tick(halfDay);
  assert.equal(await hosted.refresh(), 0);
  update({ ends_at: sub.ends_at, cancel_at_period_end: true });
  await send();
  assert.equal(await worker.verify(await workspace()), plans[1]);
});

test("a suspended upgrade can recover on the original paid plan with the same checkout", async t => {
  const { worker, workspace, send, changePlan, update } = await suspendedUpgrade(t);
  changePlan(0);
  update({ status: "active", past_due_at: null });
  await send();
  assert.equal(await worker.verify(await workspace()), plans[0]);
});

test("a changed plan cannot recover on a forged marker, another subscription or an altered checkout", async t => {
  const { store, id, keys, binding, polar, worker, workspace, send, sub, update, checkout, changePlan } = await suspendedUpgrade(t);
  update({ status: "active" });
  const marker = await store.one("SELECT * FROM split_billing_retries WHERE workspace=?", id);
  const refusedRecovery = async () => {
    await assert.rejects(send(), refused(409));
    await assert.rejects(worker.verify(await workspace()), refused(402));
  };
  await store.run("UPDATE split_billing_retries SET proof=? WHERE workspace=?", "0".repeat(128) + marker.proof.slice(128), id);
  await refusedRecovery();
  await store.run("UPDATE split_billing_retries SET proof=? WHERE workspace=?", marker.proof, id);
  const foreign = splitBilling(store, polar, keys, hash("other"));
  checkout.metadata.carbon_binding = hash("other");
  const event = polar.signed(id);
  await assert.rejects(foreign.webhook(event.body, event.headers), refused(409));
  checkout.metadata.carbon_binding = binding;
  const replacement = randomUUID();
  polar.subscriptions.set(replacement, { ...sub, id: replacement });
  polar.customers.get(id).active_subscriptions[0].id = replacement;
  await refusedRecovery();
  polar.customers.get(id).active_subscriptions[0].id = sub.id;
  changePlan(2);
  await refusedRecovery();
  changePlan(1);
  const other = randomUUID();
  polar.checkouts.set(other, { ...checkout, id: other });
  sub.checkout_id = other;
  await refusedRecovery();
  sub.checkout_id = checkout.id;
  for (const change of [
    { metadata: { carbon_binding: hash("other") } }, { external_customer_id: randomUUID() },
    { customer_id: randomUUID() }, { subscription_id: randomUUID() }, { status: "confirmed" },
    { amount: 1 }, { currency: "eur" }, { discount_id: randomUUID() }, { discount_amount: 1 },
  ]) {
    polar.checkouts.set(checkout.id, { ...checkout, ...change });
    await refusedRecovery();
  }
  const otherPrice = structuredClone(checkout);
  otherPrice.product_price_id = otherPrice.product.prices[0].id = randomUUID();
  polar.checkouts.set(checkout.id, otherPrice);
  await refusedRecovery();
  polar.checkouts.set(checkout.id, checkout);
  update({ discount_id: randomUUID() });
  await refusedRecovery();
  update({ discount_id: null });
  await send();
  assert.equal(await worker.verify(await workspace()), plans[1]);
});

test("a new checkout retires the prior changed-plan recovery marker", async t => {
  const { store, id, visit, workspace, send, polar, worker } = await suspendedUpgrade(t);
  const marker = () => store.one("SELECT * FROM split_billing_retries WHERE workspace=?", id);
  assert(await marker());
  await visit("max");
  assert.equal(await marker(), undefined);
  await send(polar.pay(id));
  assert.equal(await worker.verify(await workspace()), plans[2]);
});

test("signed customer deletion clears the changed-plan marker before account removal", async t => {
  const { store, id, workspace, send, polar, worker, update, pro } = await suspendedUpgrade(t);
  update({ status: "canceled" });
  await send();
  assert(await store.one("SELECT 1 FROM split_billing_retries WHERE workspace=? AND attempt=0", id));
  await send(polar.signed(id, "customer.deleted"));
  assert.equal(await store.one("SELECT * FROM split_billing_retries WHERE workspace=?", id), undefined);
  assert(await store.one("SELECT 1 FROM split_deleted_customers WHERE digest=?", hash(JSON.stringify([id, pro.customer]))));
  update({ status: "active" });
  await assert.rejects(send(), refused(409));
  await assert.rejects(worker.verify(await workspace()), refused(402));
});

test("scheduled cancellation keeps the proof to period end but late events cannot restore a revoked plan", async t => {
  const { worker, workspace, sub, send, update, polar, id, hosted } = await paidWorkspace(t);
  update({ cancel_at_period_end: true, canceled_at: new Date().toISOString(), ends_at: sub.current_period_end });
  await send();
  const w = await workspace();
  assert.equal(await worker.verify(w), plans[0]);
  t.mock.timers.setTime(w.expires * 1000 - 1000);
  assert.equal(await hosted.refresh(), 1);
  assert.equal((await worker.verifiedAccess(w)).verifiedUntil, w.expires);
  const delayed = polar.signed(id);
  t.mock.timers.tick(1000);
  await assert.rejects(worker.verify(w), refused(402));
  update({ status: "canceled" });
  sub.ended_at = sub.current_period_end;
  await send();
  await send(delayed);
  assert.equal((await workspace()).subscription, null);
  await assert.rejects(worker.verify(await workspace()), refused(402));
});

test("the dedicated organization token uses the SDK production server, never sandbox settings", async t => {
  const env = { CARBON_BOAT_POLAR_ORGANIZATION: randomUUID(), CARBON_BOAT_POLAR_TOKEN: "polar_oat_" + "a".repeat(40),
    CARBON_BOAT_POLAR_WEBHOOK: "whsec_" + "b".repeat(40), CARBON_BOAT_PLUS_PRODUCT: randomUUID(),
    CARBON_BOAT_PRO_PRODUCT: randomUUID(), CARBON_BOAT_MAX_PRODUCT: randomUUID() };
  for (const field of Object.keys(env)) assert.throws(() => livePolar({ ...env, [field]: "" }), refused(503));
  for (const change of [
    { CARBON_BOAT_POLAR_TOKEN: "polar_oat_sandbox_" + secret() }, { CARBON_BOAT_POLAR_WEBHOOK: "test-" + secret() },
    { CARBON_BOAT_POLAR_TOKEN: env.CARBON_BOAT_POLAR_WEBHOOK }, { CARBON_SPLIT_SANDBOX_WEBHOOK: secret() },
    { CARBON_BOAT_PLUS_PRODUCT: "test-plus" }, { CARBON_BOAT_PRO_PRODUCT: env.CARBON_BOAT_MAX_PRODUCT },
    { CARBON_BOAT_POLAR_ORGANIZATION: "demo" }, { POLAR_PLUS_PRODUCT: randomUUID() },
  ]) assert.throws(() => livePolar({ ...env, ...change }), refused(503));
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({}));
  const polar = livePolar(env);
  assert.equal(polar.live, true);
  assert.deepEqual(polar.products, [env.CARBON_BOAT_PLUS_PRODUCT, env.CARBON_BOAT_PRO_PRODUCT, env.CARBON_BOAT_MAX_PRODUCT]);
  await polar.api.customers.getStateExternal("workspace");
  const [target, { headers }] = fetch.mock.calls[0].arguments;
  assert.equal(new URL(target).origin, "https://api.polar.sh");
  assert.equal(headers.get("Polar-Organization"), env.CARBON_BOAT_POLAR_ORGANIZATION);
  assert.equal(headers.get("Polar-Version"), "2026-10");
});

test("hosted signing rejects sandbox, demo, symmetric keys, missing binding and credentials outside billing", async t => {
  const { store, polar, reader, keys, binding, config, api, billing, id, worker } = await fixture(t);
  for (const [provider, proof, domain] of [
    [polar, keys, null], [polar, keys, ""], [polar, secret(), binding], [polar, { publicKey: keys.publicKey }, binding],
    [reader, keys, binding], [{ ...polar, live: false }, keys, binding], [{ ...polar, demo: true }, keys, binding],
    [{ ...polar, organizationId: null }, keys, binding], [{ ...polar, products: ["test-plus","test-pro","test-max"] }, keys, binding],
  ]) assert.throws(() => splitBilling(store, provider, proof, domain), refused(503));
  for (const change of [{ role: "api" }, { role: "worker" }, { billingUrl: "https://other.example.test" },
    { url: "http://cloud.example.test", billingUrl: "http://cloud.example.test" }, { polar: { ...polar, demo: true } }]) {
    assert.throws(() => splitCheckout(store, { ...config, ...change }), refused(503));
  }
  await assert.rejects(api.redeem(secret()), refused(403));
  await assert.rejects(billing.issue("checkout", id, "owner", "plus"), refused(403));
  await assert.rejects(worker.refresh(), refused(403));
  await assert.rejects(worker.webhook("", {}), refused(403));
});

test("only a fresh signed event for the completed checkout grants access in this deployment", async t => {
  const { store, polar, reader, keys, id, worker, workspace, send, visit, ticket, billing } = await fixture(t);
  const token = await ticket();
  const link = await billing.redeem(token);
  assert.match(link, /^https:\/\/polar\.sh\/checkout\/polar_c_/);
  await assert.rejects(billing.redeem(token), refused(404));
  assert.equal(await visit("pro"), link);
  const event = polar.pay(id);
  await assert.rejects(send({ ...event, body: event.body + " " }), refused(400));
  t.mock.timers.tick(301_000);
  await assert.rejects(send(event), refused(400));
  await assert.rejects(worker.verify(await workspace()), refused(402));
  const fresh = polar.signed(id);
  await send(fresh);
  await assert.rejects(send(fresh), refused(409));
  const w = await workspace();
  assert.equal(await worker.verify(w), plans[1]);
  assert.equal(w.checkout, null);
  for (const domain of [null, hash("other")]) {
    await assert.rejects(splitBilling(store, reader, { publicKey: keys.publicKey }, domain).verify(w), refused(402));
  }
  assert.match(await visit("portal"), /^https:\/\/polar\.sh\/team\/portal\?customer_session_token=/);
  const customer = polar.customers.get(id);
  customer.active_subscriptions = [];
  await send();
  await assert.rejects(worker.verify(w), refused(402));
  assert.equal((await workspace()).subscription, null);
});

test("a full-price checkout grants access with tax included or added, never with inconsistent totals", async t => {
  const { polar, workspace, visit, id, send, worker } = await fixture(t);
  await visit();
  const order = polar.checkouts.get((await workspace()).checkout);
  polar.pay(id);
  const inclusive = { ...order, tax_behavior: "inclusive", net_amount: 1250, tax_amount: 250, total_amount: 1500 };
  for (const change of [
    { tax_amount: 249 }, { total_amount: 1499 }, { tax_behavior: "exclusive" }, { tax_behavior: null },
    { tax_amount: -1, net_amount: 1501 }, { tax_amount: 250.5, net_amount: 1249.5 },
    { tax_amount: 1500, net_amount: 0 }, { discount_amount: 1 }, { discount_id: randomUUID() },
    { tax_behavior: null, tax_amount: null, net_amount: 1500 },
    { tax_behavior: "exclusive", net_amount: 1500, total_amount: 1749 },
  ]) {
    Object.assign(order, inclusive, change);
    await assert.rejects(send(), refused(409));
    await assert.rejects(worker.verify(await workspace()), refused(402));
  }
  Object.assign(order, inclusive);
  await send();
  const paid = await workspace();
  assert.equal(await worker.verify(paid), plans[0]);
  polar.customers.get(id).active_subscriptions = [];
  await send();
  await assert.rejects(worker.verify(paid), refused(402));

  await visit();
  const next = polar.checkouts.get((await workspace()).checkout);
  const renewed = polar.pay(id);
  Object.assign(next, { tax_behavior: "exclusive", net_amount: 1500, tax_amount: 300, total_amount: 1800 });
  await send(renewed);
  assert.equal(await worker.verify(await workspace()), plans[0]);
});

test("a transient first verification failure lets Polar retry without granting access twice", async t => {
  const { polar, workspace, visit, id, send } = await fixture(t);
  await visit();
  const event = polar.pay(id);
  const order = polar.checkouts.get((await workspace()).checkout);
  const { get } = polar.api.subscriptions;
  for (const [service, method, status] of [[polar.api.customers, "getStateExternal", 409],
    [polar.api.subscriptions, "get", 502], [polar.api.checkouts, "get", 502]]) {
    const original = service[method];
    service[method] = async () => { throw Object.assign(new Error("not visible yet"), { statusCode: 404 }); };
    await assert.rejects(send(event), refused(status));
    service[method] = original;
  }
  const customer = polar.customers.get(id);
  const active = customer.active_subscriptions;
  customer.active_subscriptions = [];
  await assert.rejects(send(event), refused(409));
  customer.active_subscriptions = active;
  polar.api.subscriptions.get = async () => { throw new Error("unavailable"); };
  await assert.rejects(send(event), refused(502));
  polar.api.subscriptions.get = get;
  for (const status of ["open", "confirmed"]) {
    order.status = status;
    await assert.rejects(send(event), refused(409));
  }
  assert.equal((await workspace()).plan, null);
  order.status = "succeeded";
  await send(event);
  assert.equal((await workspace()).plan, "plus");
  await assert.rejects(send(event), refused(409));
});

test("a new checkout after cancellation retires the old subscription's verification retry", async t => {
  const { polar, workspace, visit, id, send, worker, hosted } = await fixture(t);
  await visit();
  await send(polar.pay(id));
  const first = await workspace();
  const { get } = polar.api.subscriptions;
  polar.api.subscriptions.get = async () => { throw new Error("unavailable"); };
  await assert.rejects(send(), refused(502));
  polar.api.subscriptions.get = get;
  await assert.rejects(visit(), refused(409));
  polar.customers.get(id).active_subscriptions = [];
  await visit("pro");
  await send(polar.pay(id));
  const next = await workspace();
  assert.notEqual(next.subscription, first.subscription);
  t.mock.timers.tick(60_000);
  assert.equal(await hosted.refresh(), 0);
  assert.equal(await worker.verify(next), plans[1]);
});

test("the live listener rejects foreign checkout and portal replies before redirecting", async t => {
  const { polar, workspace, visit, id, send } = await fixture(t);
  const { create } = polar.api.checkouts;
  for (const change of [
    { url: "https://sandbox.polar.sh/checkout/id" }, { url: url + "/fixture/id" }, { organization_id: randomUUID() },
    { return_url: url + "/other" }, { amount: 1 }, { currency: "eur" }, { allow_trial: true },
    { allow_discount_codes: true }, { product_price_id: randomUUID() }, { products: [] }, { is_payment_required: false },
    { metadata: { carbon_binding: hash("other") } },
  ]) {
    polar.api.checkouts.create = async fields => ({ ...await create(fields), ...change });
    await assert.rejects(visit(), refused(502));
    assert.equal((await workspace()).checkout, null);
    t.mock.timers.tick(60_000);
  }
  polar.checkouts.clear();
  polar.api.checkouts.create = create;
  await visit();
  await send(polar.pay(id));
  const session = polar.api.customerSessions.create;
  for (const change of [
    { customer_portal_url: "https://sandbox.polar.sh/team/portal?customer_session_token=bad" },
    { customer_portal_url: "https://polar.sh/team/portal?customer_session_token=bad" },
    { customer_id: randomUUID() }, { customer: { ...polar.customers.get(id), organization_id: randomUUID() } },
  ]) {
    polar.api.customerSessions.create = async fields => ({ ...await session(fields), ...change });
    await assert.rejects(visit("portal"), refused(502));
  }
});

test("customer state alone cannot activate an unlinked, unpaid or mismatched subscription", async t => {
  const { store, polar, workspace, visit, id, send } = await fixture(t);
  await visit();
  const checkout = (await workspace()).checkout;
  polar.pay(id);
  const order = polar.checkouts.get(checkout), customer = polar.customers.get(id);
  const state = customer.active_subscriptions[0], sub = polar.subscriptions.get(state.id);
  const validEvent = polar.signed(id);
  const org = customer.organization_id;
  customer.organization_id = randomUUID();
  await assert.rejects(send(validEvent), refused(409));
  customer.organization_id = org;
  await assert.rejects(send(validEvent), refused(409));
  await store.run("UPDATE workspaces SET checkout=NULL");
  await assert.rejects(send(), refused(409));
  await store.run("UPDATE workspaces SET checkout=?", checkout);
  for (const [item, change] of [
    [customer, { organization_id: randomUUID() }], [sub.customer, { organization_id: randomUUID() }],
    [sub, { customer_id: randomUUID() }], [sub, { checkout_id: randomUUID() }], [sub, { recurring_interval_count: 2 }],
    [sub, { currency: "eur" }], [sub, { product_id: polar.products[1] }], [sub, { amount: 1 }], [sub, { status: "trialing" }],
    [sub.product, { organization_id: randomUUID() }], [sub.prices[0], { amount_type: "custom" }],
    [sub.prices[0], { price_amount: 1 }], [sub.prices[0], { price_currency: "eur" }],
    [order, { organization_id: randomUUID() }], [order, { external_customer_id: "other" }], [order, { status: "confirmed" }],
    [order, { metadata: { carbon_binding: hash("other") } }], [order, { net_amount: 0 }],
    [order, { customer_id: randomUUID() }], [order, { product_id: polar.products[1] }], [order, { subscription_id: randomUUID() }],
  ]) {
    const before = { ...item };
    Object.assign(item, change);
    await assert.rejects(send(), refused(409));
    assert.equal((await workspace()).plan, null);
    Object.assign(item, before);
  }
  await send();
  assert.equal((await workspace()).plan, "plus");
});

test("a refresh checks the authoritative product and subscription again after activation", async t => {
  const { polar, visit, send, hosted, worker, id, workspace } = await fixture(t);
  await visit("max");
  await send(polar.pay(id));
  const w = await workspace();
  assert.equal(await worker.verify(w), plans[2]);
  polar.subscriptions.get(w.subscription).product.organization_id = randomUUID();
  t.mock.timers.tick(halfDay);
  assert.equal(await hosted.refresh(), 1);
  await assert.rejects(worker.verify(w), refused(402));
});

test("an existing proof cannot switch subscriptions, and recovery must recheck the checkout deployment", async t => {
  const { polar, visit, send, id, worker, workspace } = await fixture(t);
  await visit();
  await send(polar.pay(id));
  const w = await workspace();
  const sub = polar.subscriptions.get(w.subscription);
  const replacement = randomUUID();
  polar.customers.get(id).active_subscriptions[0].id = replacement;
  polar.subscriptions.set(replacement, { ...sub, id: replacement });
  await assert.rejects(send(), refused(409));
  await assert.rejects(worker.verify(w), refused(402));
  polar.checkouts.get(sub.checkout_id).metadata.carbon_binding = hash("other");
  await assert.rejects(send(), refused(409));
  await assert.rejects(worker.verify(await workspace()), refused(402));
});

test("billing refresh revokes on lookup failure and only this deployment can use the retry", async t => {
  const { store, polar, keys, worker, hosted, workspace, visit, id, send } = await fixture(t);
  await visit();
  await send(polar.pay(id));
  const w = await workspace();
  const { get } = polar.api.subscriptions;
  polar.api.subscriptions.get = async () => { throw new Error("unavailable"); };
  t.mock.timers.tick(halfDay);
  assert.equal(await hosted.refresh(), 1);
  await assert.rejects(worker.verify(w), refused(402));
  const retry = await store.one("SELECT * FROM split_billing_retries");
  assert.equal(retry.subscription, w.subscription);
  polar.api.subscriptions.get = get;
  t.mock.timers.tick(60_000);
  assert.equal(await hosted.refresh(), 1);
  assert.equal(await worker.verify(w), plans[0]);
  polar.api.subscriptions.get = async () => { throw new Error("unavailable"); };
  await assert.rejects(send(), refused(502));
  polar.api.subscriptions.get = get;
  t.mock.timers.tick(60_000);
  const other = splitBilling(store, polar, keys, hash("other"));
  assert.equal(await other.refresh(), 0);
  await assert.rejects(other.verify(w), refused(402));
  assert.equal(await store.one("SELECT * FROM split_billing_retries"), undefined);
  await send();
  await send(polar.signed(id, "customer.deleted"));
  await assert.rejects(send(), refused(409));
  await assert.rejects(worker.verify(w), refused(402));
});
