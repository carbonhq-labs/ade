import assert from "node:assert/strict";
import { test } from "node:test";
import { fixturePolar } from "./fixture-polar.mjs";
import { now, Refusal } from "./plans.mjs";
import { checkoutSchema, splitCheckout } from "./splitCheckout.mjs";
import { hash, open, secret } from "./store.mjs";

const url = "http://127.0.0.1:4719";
const billingUrl = "http://127.0.0.1:4720";
const refused = status => error => error instanceof Refusal && error.status === status;

async function fixture(t) {
  const store = open(":memory:");
  t.after(() => store.close());
  await store.exec(`CREATE TABLE "user"(id TEXT PRIMARY KEY,"emailVerified" INTEGER);
    INSERT INTO "user" VALUES('owner',1),('other',1);`);
  await store.initialize();
  await store.exec(checkoutSchema);
  const { id } = await store.create("Team", "owner");
  await store.run("INSERT INTO members VALUES(?,'other')", id);
  const polar = fixturePolar(billingUrl);
  const config = { url, billingUrl, polar };
  const api = splitCheckout(store, { url, billingUrl, polar: { products: polar.products } });
  const billing = splitCheckout(store, config);
  const ticket = async (plan = "plus") => {
    const { url } = plan === "portal" ? await api.issue("portal", id, "owner") : await api.issue("checkout", id, "owner", plan);
    return url.split("/").at(-1);
  };
  const workspace = () => store.one("SELECT * FROM workspaces WHERE id=?", id);
  return { id, store, config, polar, api, ticket, workspace, redeem: billing.redeem };
}

test("the API stores only a digest, and exactly one billing request can redeem it", async t => {
  const { api, config, id, polar, store, redeem, workspace } = await fixture(t);
  const create = t.mock.method(polar.api.checkouts, "create");
  const result = await api.issue("checkout", id, "owner", "pro");
  const token = result.url.split("/").at(-1);
  assert.match(token, /^[\w-]{43}$/);
  assert.deepEqual(result, { url: `${billingUrl}/handoff/${token}` });
  assert.equal(create.mock.callCount(), 0);
  assert.equal(api.sync, undefined);
  const row = await store.one("SELECT * FROM split_checkout_tickets");
  assert.equal(row.digest, hash(token));
  assert(!JSON.stringify(row).includes(token));
  assert(row.expires > now() && row.expires <= now() + 60);
  await assert.rejects(api.redeem(token), refused(403));
  const second = splitCheckout(store, config);
  const attempts = await Promise.allSettled([redeem(token), second.redeem(token)]);
  assert.equal(attempts.filter(r => r.status === "fulfilled").length, 1);
  assert(refused(404)(attempts.find(r => r.status === "rejected").reason));
  assert.equal(create.mock.callCount(), 1);
  const [body, options] = create.mock.calls[0].arguments;
  assert.equal(body.external_customer_id, id);
  assert.equal(body.success_url, url + "/return");
  assert.equal(body.return_url, url + "/return");
  assert.equal(body.products[0], "test-pro");
  assert.deepEqual(options, { timeout: 5 });
  const w = await workspace();
  assert.equal(attempts.find(r => r.status === "fulfilled").value, billingUrl + "/fixture/" + w.checkout);
  assert.equal(w.plan, null);
  assert.equal(w.customer, null);
  assert.equal(w.subscription, null);
  assert.equal((await store.one("SELECT digest FROM split_checkout_tickets")).digest, null);
  for (const value of [token, secret(), hash(token), token + "?", null, [token]]) await assert.rejects(redeem(value), refused(404));
});

test("concurrent links reopen one order, a new selection updates it and success alone never activates", async t => {
  const { ticket, polar, workspace, redeem } = await fixture(t);
  const create = t.mock.method(polar.api.checkouts, "create");
  const [a, b] = await Promise.all([ticket(), ticket()]);
  const [first, repeated] = await Promise.all([redeem(a), redeem(b)]);
  assert.equal(first, repeated);
  assert.equal(await redeem(await ticket("max")), first);
  assert.equal(create.mock.callCount(), 1);
  const order = await polar.api.checkouts.get((await workspace()).checkout);
  assert.equal(order.product_id, "test-max");
  order.status = "succeeded";
  await assert.rejects(redeem(await ticket()), refused(409));
  assert.equal((await workspace()).plan, null);
  order.status = "expired";
  assert.notEqual(await redeem(await ticket()), first);
  assert.equal(create.mock.callCount(), 2);
});

test("only a current verified member who owns this workspace can issue or redeem", async t => {
  const { api, id, store, ticket, redeem, polar } = await fixture(t);
  const create = t.mock.method(polar.api.checkouts, "create");
  await assert.rejects(api.issue("sync", id, "owner"), refused(404));
  await assert.rejects(api.issue("checkout", id, "owner", "free"), refused(400));
  await assert.rejects(api.issue("checkout", id, "other", "plus"), refused(403));
  await assert.rejects(api.issue("checkout", "wrong", "owner", "plus"), refused(403));
  await assert.rejects(api.issue("portal", id, "owner", "plus"), refused(400));
  await assert.rejects(api.issue("portal", id, "owner"), refused(400));
  for (const [revoke, restore] of [
    [`UPDATE "user" SET "emailVerified"=0`, `UPDATE "user" SET "emailVerified"=1`],
    ["UPDATE workspaces SET owner='other'", "UPDATE workspaces SET owner='owner'"],
  ]) {
    const token = await ticket();
    await store.run(revoke);
    await assert.rejects(ticket(), refused(403));
    await assert.rejects(redeem(token), refused(403));
    await store.run(restore);
    await assert.rejects(redeem(token), refused(404));
  }
  const removed = await ticket();
  await store.run(`DELETE FROM members WHERE "user"='owner'`);
  await assert.rejects(ticket(), refused(403));
  await store.run("INSERT INTO members VALUES(?,'owner')", id);
  await assert.rejects(redeem(removed), refused(404));
  assert.equal(create.mock.callCount(), 0);
});

test("issued and spent tickets share a bounded one-minute window", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { ticket, store, redeem, api } = await fixture(t);
  const expiring = await ticket();
  await redeem(await ticket());
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => ticket()));
  assert.equal(results.filter(r => r.status === "fulfilled").length, 3);
  assert(results.filter(r => r.status === "rejected").every(r => refused(429)(r.reason)));
  for (let i = 0; i < 19; i++) {
    const { id } = await store.create("Extra", "owner");
    for (let n = 0; n < 5; n++) await api.issue("checkout", id, "owner", "pro");
  }
  const { id } = await store.create("Full", "owner");
  await assert.rejects(api.issue("checkout", id, "owner", "plus"), refused(429));
  t.mock.timers.tick(60_000);
  await assert.rejects(redeem(expiring), refused(404));
  await ticket();
  assert.equal((await store.one("SELECT COUNT(*) AS count FROM split_checkout_tickets")).count, 1);
});

test("a portal uses the linked customer, never another workspace or an unverified account", async t => {
  const { id, store, polar, ticket, workspace, redeem } = await fixture(t);
  const pending = await ticket();
  await store.run("UPDATE workspaces SET customer=?,subscription='sub',plan='pro'", id);
  const customer = { id, external_id: id, active_subscriptions: [{ id: "sub" }] };
  polar.customers.set(id, customer);
  const sessions = t.mock.method(polar.api.customerSessions, "create");
  await assert.rejects(redeem(pending), refused(409));
  await assert.rejects(ticket(), refused(409));
  const before = await workspace();
  const token = await ticket("portal");
  await store.run(`UPDATE "user" SET "emailVerified"=0`);
  await assert.rejects(redeem(token), refused(403));
  await store.run(`UPDATE "user" SET "emailVerified"=1`);
  customer.external_id = "other";
  await assert.rejects(redeem(await ticket("portal")), refused(409));
  assert.equal(sessions.mock.callCount(), 0);
  customer.external_id = id;
  const link = await redeem(await ticket("portal"));
  assert(link.startsWith(billingUrl + "/fixture/"));
  assert.deepEqual(sessions.mock.calls[0].arguments[0], { customer_id: id, return_url: url + "/return" });
  assert.deepEqual(await workspace(), before);
  await store.run("UPDATE workspaces SET subscription=NULL,plan=NULL");
  await assert.rejects(redeem(await ticket()), refused(409));
});

test("provider errors and mismatched orders consume the ticket without leaking secrets or storing a checkout", async t => {
  const { ticket, polar, workspace, redeem } = await fixture(t);
  const { create } = polar.api.checkouts;
  polar.api.checkouts.create = async () => { throw new Error(polar.secret); };
  const token = await ticket();
  await assert.rejects(redeem(token), e => refused(502)(e) && !String(e).includes(polar.secret));
  await assert.rejects(redeem(token), refused(404));
  for (const change of [{ amount: 1 }, { external_customer_id: "other" }, { status: "succeeded" }, { currency: "eur" }]) {
    polar.api.checkouts.create = async fields => ({ ...await create(fields), ...change });
    await assert.rejects(redeem(await ticket()), refused(502));
  }
  assert.equal((await workspace()).checkout, null);
});

test("browser destinations are confined to the sandbox or this billing service's fixture", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { id, ticket, redeem, config, store, polar, workspace } = await fixture(t);
  for (const origin of [url, "https://example.test", billingUrl + "/", "http://name:pw@127.0.0.1:4720"]) {
    assert.throws(() => splitCheckout(store, { ...config, billingUrl: origin }), refused(503));
  }
  const { create } = polar.api.checkouts;
  for (const link of [
    "https://polar.sh/checkout/id", "https://sandbox-api.polar.sh/checkout/id",
    "http://sandbox.polar.sh/checkout/id", "https://sandbox.polar.sh.example.test/checkout/id",
    "https://sandbox.polar.sh@evil.test/checkout/id", "https://user:pw@sandbox.polar.sh/checkout/id",
    "https://sandbox.polar.sh:444/checkout/id", "https://sandbox.polar.sh/anything",
    "https://sandbox.polar.sh/checkout/id\r\nSet-Cookie:value", "javascript:alert(1)", "/checkout/id",
    url + "/fixture/id", billingUrl + "/handoff/id", billingUrl + "/fixture/../other", billingUrl + "/fixture/id?next=evil",
  ]) {
    t.mock.timers.tick(60_000);
    polar.api.checkouts.create = async fields => ({ ...await create(fields), url: link });
    await assert.rejects(redeem(await ticket()), refused(502));
    assert.equal((await workspace()).checkout, null);
  }
  delete polar.demo;
  polar.api.checkouts.create = create;
  await assert.rejects(redeem(await ticket()), refused(502));
  const checkout = "https://sandbox.polar.sh/checkout/polar_c_test";
  polar.api.checkouts.create = async fields => ({ ...await create(fields), url: checkout });
  assert.equal(await redeem(await ticket()), checkout);
  await store.run("UPDATE workspaces SET customer=?", id);
  polar.customers.set(id, { id, external_id: id, active_subscriptions: [] });
  polar.api.customerSessions.create = async () => ({ customer_id: id, customer_portal_url: "https://evil.test/" });
  await assert.rejects(redeem(await ticket("portal")), refused(502));
  const portal = "https://sandbox.polar.sh/team/portal?customer_session_token=test";
  t.mock.timers.tick(60_000);
  polar.api.customerSessions.create = async () => ({ customer_id: "other", customer_portal_url: portal });
  await assert.rejects(redeem(await ticket("portal")), refused(502));
  polar.api.customerSessions.create = async () => ({ customer_id: id, customer_portal_url: portal });
  assert.equal(await redeem(await ticket("portal")), portal);
});
