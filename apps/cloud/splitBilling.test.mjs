import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import { fixturePolar } from "./fixture-polar.mjs";
import { now, plans, Refusal } from "./plans.mjs";
import { splitBilling, splitBillingSchema } from "./splitBilling.mjs";
import { open, secret } from "./store.mjs";

const refused = status => error => error instanceof Refusal && error.status === status;
const date = seconds => new Date(seconds * 1000).toISOString();

async function fixture(t) {
  const host = process.env.CARBON_TEST_PG_SOCKET;
  let url, drop;
  if (host) {
    assert(host.startsWith("/"), "Tests require a local Postgres socket");
    const admin = new pg.Client({ host, database: "postgres" });
    await admin.connect();
    const name = "billing_" + randomUUID().replaceAll("-", "");
    await admin.query("CREATE DATABASE " + name);
    url = "postgres:///" + name + "?host=" + encodeURIComponent(host);
    drop = async () => { await admin.query("DROP DATABASE " + name); await admin.end(); };
  }
  const store = open(":memory:", url);
  t.after(async () => { await store.close(); await drop?.(); });
  await store.exec(`CREATE TABLE "user"(id TEXT PRIMARY KEY);`);
  await store.initialize();
  await store.exec(splitBillingSchema);
  await store.exec("INSERT INTO workspaces(id,name) VALUES('w','Team'),('other','Other')");
  const polar = fixturePolar("");
  const key = secret();
  const hosted = splitBilling(store, polar, key);
  const worker = splitBilling(store, { products: polar.products }, key);
  const sub = { id: "subscription", product_id: polar.products[0], status: "active", amount: 2000,
    currency: "usd", recurring_interval: "month", current_period_start: date(now() - 60),
    current_period_end: date(now() + 30 * 86400) };
  const customer = { id: "customer", external_id: "w", active_subscriptions: [sub] };
  polar.customers.set("w", customer);
  const send = ({ body, headers } = polar.signed(customer)) => hosted.webhook(body, headers);
  const workspace = (id = "w") => store.one("SELECT * FROM workspaces WHERE id=?", id);
  return { store, polar, key, worker, send, workspace, customer, sub };
}

test("only fresh signed deliveries reconcile, and one receipt wins across concurrent handlers", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { store, polar, key, worker, send, workspace, customer } = await fixture(t);
  const signed = polar.signed({ ...customer, email: "private@example.test", active_subscriptions: [] });
  await assert.rejects(send({ ...signed, body: signed.body + " " }), refused(400));
  await assert.rejects(worker.webhook(signed.body, signed.headers), refused(403));
  t.mock.timers.tick(301_000);
  await assert.rejects(send(signed), refused(400));
  const future = polar.signed(customer);
  t.mock.timers.setTime(Date.now() - 301_000);
  await assert.rejects(send(future), refused(400));
  assert.equal(await store.one("SELECT * FROM split_billing_receipts"), undefined);
  const second = splitBilling(store, polar, key);
  const results = await Promise.allSettled([send(signed), second.webhook(signed.body, signed.headers)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert(refused(409)(results.find(r => r.status === "rejected").reason));
  const w = await workspace();
  assert.equal(w.customer, customer.id);
  assert.equal(w.subscription, customer.active_subscriptions[0].id);
  assert.equal(await worker.verify(w), plans[0]);
  const logs = await store.all("SELECT actor,action FROM workspace_log");
  assert.deepEqual(logs.map(r => [r.actor, r.action]), [["polar", "Verified paid subscription"]]);
  const receipt = await store.one("SELECT * FROM split_billing_receipts");
  assert.match(receipt.digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(Object.keys(receipt), ["digest", "received"]);
  await store.run("DELETE FROM workspaces WHERE id='w'");
  assert.equal(await store.one("SELECT * FROM split_entitlements"), undefined);
  assert.equal(await store.one("SELECT * FROM workspace_log"), undefined);
  await assert.rejects(worker.verify(w), refused(402));
  await assert.rejects(splitBilling(store, polar, key).webhook(signed.body, signed.headers), refused(409));
});

test("offline verification rejects hand-written plans, changed mappings, stale snapshots and tampered proofs", async t => {
  const { store, polar, key, worker, send, workspace } = await fixture(t);
  await store.run("UPDATE workspaces SET plan='max',period=?,expires=? WHERE id='w'", now(), now() + 3600);
  await assert.rejects(worker.verify(await workspace()), refused(402));
  await send();
  const w = await workspace();
  const products = polar.products;
  await assert.rejects(splitBilling(store, { products }, secret()).verify(w), refused(402));
  await assert.rejects(splitBilling(store, { products: products.toReversed() }, key).verify(w), refused(402));
  assert.throws(() => splitBilling(store, { products: products.map(() => products[0]) }, key));
  assert.throws(() => splitBilling(store, polar, polar.secret));
  for (const [field, value] of Object.entries({ customer: "c2", subscription: "s2", plan: "max",
    period: w.period + 1, expires: w.expires + 1 })) {
    await assert.rejects(worker.verify({ ...w, [field]: value }), refused(402));
    await store.run(`UPDATE workspaces SET ${field}=? WHERE id='w'`, value);
    await assert.rejects(worker.verify(w), refused(402));
    await assert.rejects(worker.verify(await workspace()), refused(402));
    await store.run(`UPDATE workspaces SET ${field}=? WHERE id='w'`, w[field]);
  }
  for (const change of ["verified=verified-1", "product='test-max'", "proof='invalid'", "proof='" + "0".repeat(64) + "'"]) {
    await store.run("UPDATE split_entitlements SET " + change);
    await assert.rejects(worker.verify(w), refused(402));
    await send();
  }
  await store.run("UPDATE workspaces SET customer=NULL,subscription=NULL WHERE id='w'");
  await store.run("UPDATE workspaces SET customer=?,subscription=?,plan=?,period=?,expires=? WHERE id='other'",
    w.customer, w.subscription, w.plan, w.period, w.expires);
  await store.run("UPDATE split_entitlements SET workspace='other'");
  await assert.rejects(worker.verify(await workspace("other")), refused(402));
});

test("subscriptions require an unambiguous active monthly USD product at its exact price", async t => {
  const { polar, worker, send, workspace, customer, sub } = await fixture(t);
  for (const change of [{ status: "trialing" }, { amount: 1999 }, { amount: 2001 }, { currency: "eur" },
    { product_id: "unknown" }, { product_id: polar.products[2] }, { recurring_interval: "year" },
    { recurring_interval_count: 3 }, { id: "" }, { current_period_start: date(now() + 600) },
    { current_period_end: date(now()) }, { current_period_end: "invalid" }, { ends_at: date(now()) },
    { current_period_end: date(now() + 90 * 86400) }]) {
    polar.customers.set("w", { ...customer, active_subscriptions: [{ ...sub, ...change }] });
    await send();
    assert.equal((await workspace()).plan, null);
  }
  for (const [index, plan] of plans.entries()) {
    polar.customers.set("w", { ...customer, active_subscriptions: [
      { ...sub, product_id: polar.products[index], amount: plan.dollars * 100 },
    ] });
    await send();
    assert.equal(await worker.verify(await workspace()), plan);
  }
  for (const subs of [[sub, { ...sub, id: "duplicate" }], []]) {
    polar.customers.set("w", { ...customer, active_subscriptions: subs });
    await send();
    const w = await workspace();
    assert.equal(w.subscription, null);
    assert.equal(w.plan, null);
    assert.equal(w.period, null);
    assert.equal(w.expires, null);
    await assert.rejects(worker.verify(w), refused(402));
  }
});

test("the authoritative read holds the workspace write lock and a deleted customer loses access", async t => {
  const { store, polar, worker, send, workspace, customer } = await fixture(t);
  let locked;
  polar.api.customers.getStateExternal = async id => {
    locked = store.postgres
      ? await store.db.query("SELECT id FROM workspaces WHERE id=$1 FOR UPDATE NOWAIT", [id])
        .then(() => false, error => error.code === "55P03")
      : store.db.isTransaction;
    return customer;
  };
  await send();
  assert.equal(locked, true);
  const w = await workspace();
  assert.equal(await worker.verify(w), plans[0]);
  polar.api.customers.getStateExternal = async () => { throw Object.assign(new Error(), { statusCode: 404 }); };
  await send();
  await assert.rejects(worker.verify(w), refused(402));
  assert.equal(await store.one("SELECT * FROM split_entitlements"), undefined);
  assert(await store.one("SELECT 1 FROM workspace_log WHERE workspace='w' AND action='Revoked subscription'"));
});

test("mismatches and Polar failures revoke existing access without exposing provider details", async t => {
  const { store, polar, worker, send, workspace, customer } = await fixture(t);
  await send();
  const w = await workspace();
  for (const bad of [{ id: "changed" }, { external_id: "other" }]) {
    polar.customers.set("w", { ...customer, ...bad });
    await assert.rejects(send(), refused(409));
    await assert.rejects(worker.verify(w), refused(402));
    polar.customers.set("w", customer);
    await send();
  }
  await assert.rejects(send(polar.signed({ ...customer, id: "foreign" })), refused(409));
  const replacement = { ...customer, id: "replacement" };
  polar.customers.set("w", replacement);
  await assert.rejects(send(polar.signed(replacement)), refused(409));
  assert.equal((await workspace()).customer, w.customer);
  await assert.rejects(worker.verify(w), refused(402));
  polar.customers.set("w", customer);
  const other = { ...customer, external_id: "other", id: "other-customer" };
  polar.customers.set("other", other);
  await send();
  await assert.rejects(send(polar.signed(other)), refused(409));
  assert.equal((await workspace("other")).plan, null);
  assert.equal(await worker.verify(w), plans[0]);
  polar.api.customers.getStateExternal = async () => { throw new Error("private@example.test"); };
  await assert.rejects(send(), e => refused(502)(e) && !e.message.includes("private@"));
  await assert.rejects(worker.verify(w), refused(402));
  assert.equal(await store.one("SELECT * FROM split_entitlements"), undefined);
  assert(!JSON.stringify(await store.all("SELECT * FROM workspace_log")).includes("private@"));
});

test("proof freshness and billing period expiry each bound access", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { worker, send, workspace, sub } = await fixture(t);
  await send();
  const w = await workspace();
  t.mock.timers.tick(86400_000);
  await assert.rejects(worker.verify(w), refused(402));
  sub.current_period_end = date(now() + 10);
  await send();
  const refreshed = await workspace();
  assert.equal(await worker.verify(refreshed), plans[0]);
  t.mock.timers.tick(10_000);
  await assert.rejects(worker.verify(refreshed), refused(402));
});
