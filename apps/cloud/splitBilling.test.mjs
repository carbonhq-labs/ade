import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import { fixturePolar } from "./fixture-polar.mjs";
import { now, plans, Refusal } from "./plans.mjs";
import { splitBilling, splitBillingSchema } from "./splitBilling.mjs";
import { open, secret } from "./store.mjs";

const refused = status => error => error instanceof Refusal && error.status === status;
const date = seconds => new Date(seconds * 1000).toISOString();

const halfDay = 12 * 3600_000;
function keyPair(type = "ed25519") {
  const { publicKey, privateKey } = generateKeyPairSync(type);
  return { publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64") };
}

async function fixture(t, key = secret()) {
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
  const hosted = splitBilling(store, polar, key);
  const worker = splitBilling(store, { products: polar.products }, key.publicKey ? { publicKey: key.publicKey } : key);
  const sub = { id: "subscription", product_id: polar.products[0], status: "active", amount: 2000,
    currency: "usd", recurring_interval: "month", current_period_start: date(now() - 60),
    current_period_end: date(now() + 30 * 86400) };
  const customer = { id: "customer", external_id: "w", active_subscriptions: [sub] };
  polar.customers.set("w", customer);
  const send = ({ body, headers } = polar.signed(customer)) => hosted.webhook(body, headers);
  const workspace = (id = "w") => store.one("SELECT * FROM workspaces WHERE id=?", id);
  return { store, polar, key, hosted, worker, send, workspace, customer, sub };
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

test("an Ed25519 worker can only verify, even with a Polar adapter", async t => {
  const { store, polar, key, worker, send, workspace, customer } = await fixture(t, keyPair());
  const reader = splitBilling(store, polar, { publicKey: key.publicKey });
  const delivery = polar.signed(customer);
  await assert.rejects(reader.webhook(delivery.body, delivery.headers), refused(403));
  await assert.rejects(reader.refresh(), refused(403));
  assert.throws(() => reader.startRefresh(), refused(403));
  assert.equal(await store.one("SELECT * FROM split_billing_receipts"), undefined);
  await send(delivery);
  const w = await workspace();
  assert.equal(await worker.verify(w), plans[0]);
  await assert.rejects(splitBilling(store, polar, { publicKey: keyPair().publicKey }).verify(w), refused(402));
  await assert.rejects(splitBilling(store, polar, key.publicKey).verify(w), refused(402));
  for (const bad of [keyPair("x25519"), { ...key, publicKey: keyPair().publicKey },
    { publicKey: key.privateKey }, { ...key, privateKey: key.privateKey + "!" }, {}]) {
    assert.throws(() => splitBilling(store, polar, bad));
  }
  const { proof } = await store.one("SELECT proof FROM split_entitlements");
  await store.run("UPDATE split_entitlements SET proof=?", proof.split("").reverse().join(""));
  await assert.rejects(worker.verify(w), refused(402));
});

test("the upgrade preserves legacy proofs and refreshes them across expiry without a new receipt", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { store, key, hosted, worker, send, workspace, sub } = await fixture(t);
  sub.current_period_end = date(now() + 60);
  await send();
  const w = await workspace();
  const { verified, product, proof } = await store.one("SELECT * FROM split_entitlements");
  assert.equal(proof, createHmac("sha256", key).update(JSON.stringify(["carbon/split-billing/v1", w.id,
    w.customer, w.subscription, w.plan, product, w.period, w.expires, verified])).digest("hex"));
  await store.exec("DROP TABLE split_billing_retries; DROP INDEX split_entitlement_verified; DROP INDEX split_entitlement_expiry;");
  await store.exec(splitBillingSchema);
  await store.exec(splitBillingSchema);
  assert.equal(await worker.verify(w), plans[0]);
  assert.equal(await hosted.refresh(), 0);
  t.mock.timers.tick(60_000);
  sub.current_period_start = date(now());
  sub.current_period_end = date(now() + 30 * 86400);
  await assert.rejects(worker.verify(w), refused(402));
  assert.equal(await hosted.refresh(), 1);
  const renewed = await workspace();
  assert.equal(renewed.period, w.expires);
  assert.equal(await worker.verify(renewed), plans[0]);
  await assert.rejects(worker.verify(w), refused(402));
  t.mock.timers.tick(2 * halfDay);
  await assert.rejects(worker.verify(renewed), refused(402));
  assert.equal(await hosted.refresh(), 1);
  assert.equal(await worker.verify(renewed), plans[0]);
  assert.equal((await store.all("SELECT * FROM split_billing_receipts")).length, 1);
});

test("refresh never bootstraps from an unsigned workspace, a forged proof or a forged retry", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { store, polar, hosted, worker, send, workspace } = await fixture(t);
  const calls = t.mock.method(polar.api.customers, "getStateExternal");
  await store.run(`UPDATE workspaces SET customer='customer',subscription='subscription',plan='plus',
    period=?,expires=? WHERE id='w'`, now() - 60, now() + 86400);
  assert.equal(await hosted.refresh(), 0);
  await store.run("INSERT INTO split_entitlements VALUES('w',?,?,?)", polar.products[0], now() - 86400, "0".repeat(64));
  assert.equal(await hosted.refresh(), 0);
  await store.run("INSERT INTO split_billing_retries VALUES('w','subscription',1,?,?)", now(), "0".repeat(64));
  assert.equal(await hosted.refresh(), 0);
  assert.equal(calls.mock.callCount(), 0);
  await send();
  await store.run("UPDATE workspaces SET subscription='foreign' WHERE id='w'");
  t.mock.timers.tick(halfDay);
  assert.equal(await hosted.refresh(), 0);
  assert.equal(calls.mock.callCount(), 1);
  await assert.rejects(worker.verify(await workspace()), refused(402));
});

test("refresh rechecks customer, subscription, price and cancellation, and stops after revocation", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { polar, hosted, worker, send, workspace, customer, sub } = await fixture(t);
  for (const change of [{ external_id: "other" }, { id: "foreign" }, { deleted_at: date(now()) },
    { active_subscriptions: [] }, { active_subscriptions: [{ ...sub, id: "other" }] },
    { active_subscriptions: [{ ...sub, amount: 1999 }] }]) {
    await send();
    const w = await workspace();
    t.mock.timers.tick(halfDay);
    polar.customers.set("w", { ...customer, ...change });
    assert.equal(await hosted.refresh(), 1);
    await assert.rejects(worker.verify(w), refused(402));
    assert.equal((await workspace()).plan, null);
    polar.customers.set("w", customer);
    t.mock.timers.tick(halfDay);
    assert.equal(await hosted.refresh(), 0);
  }
});

test("a temporary lookup failure clears access and recovers only the previously signed link", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { store, polar, key, hosted, worker, send, workspace } = await fixture(t, keyPair());
  const read = polar.api.customers.getStateExternal;
  const outage = async () => { throw new Error("private@example.test"); };
  polar.api.customers.getStateExternal = outage;
  await assert.rejects(send(), refused(502));
  assert.equal(await store.one("SELECT * FROM split_billing_retries"), undefined);
  polar.api.customers.getStateExternal = read;
  await send();
  const w = await workspace();
  t.mock.timers.tick(halfDay);
  polar.api.customers.getStateExternal = outage;
  assert.equal(await hosted.refresh(), 1);
  assert.equal((await workspace()).plan, null);
  assert.equal(await store.one("SELECT * FROM split_entitlements"), undefined);
  await assert.rejects(worker.verify(w), refused(402));
  polar.api.customers.getStateExternal = read;
  t.mock.timers.tick(59_000);
  assert.equal(await hosted.refresh(), 0);
  t.mock.timers.tick(1000);
  assert.equal(await splitBilling(store, polar, key).refresh(), 1);
  assert.equal(await worker.verify(w), plans[0]);
  assert.equal(await store.one("SELECT * FROM split_billing_retries"), undefined);
  assert.equal((await store.all("SELECT * FROM split_billing_receipts")).length, 2);
  assert(!JSON.stringify(await store.all("SELECT * FROM workspace_log")).includes("private@"));
});

test("failed webhooks consume their receipt and retry with bounded backoff, never by replay", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { store, polar, hosted, worker, send, workspace, customer } = await fixture(t);
  await send();
  const w = await workspace();
  const delivery = polar.signed(customer);
  const lookup = t.mock.method(polar.api.customers, "getStateExternal", async () => { throw new Error(); });
  await assert.rejects(send(delivery), refused(502));
  await assert.rejects(send(delivery), refused(409));
  for (const minutes of [1, 5, 15, 60]) {
    t.mock.timers.tick(minutes * 60_000 - 1000);
    assert.equal(await hosted.refresh(), 0);
    t.mock.timers.tick(1000);
    assert.equal(await hosted.refresh(), 1);
    await assert.rejects(worker.verify(w), refused(402));
  }
  assert.equal(lookup.mock.callCount(), 5);
  lookup.mock.restore();
  t.mock.timers.tick(halfDay);
  assert.equal(await hosted.refresh(), 0);
  assert.equal(await store.one("SELECT * FROM split_billing_retries"), undefined);
  await send();
  assert.equal(await worker.verify(w), plans[0]);
});

test("a webhook cancellation wins over an older refresh still waiting for Polar", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { store, polar, hosted, worker, send, workspace, customer } = await fixture(t);
  await send();
  const w = await workspace();
  t.mock.timers.tick(halfDay);
  const started = Promise.withResolvers(), read = Promise.withResolvers();
  polar.api.customers.getStateExternal = () => { started.resolve(); return read.promise; };
  const refresh = hosted.refresh();
  await started.promise;
  polar.api.customers.getStateExternal = async () => ({ ...customer, active_subscriptions: [] });
  await send();
  read.resolve(customer);
  assert.equal(await refresh, 0);
  await assert.rejects(worker.verify(w), refused(402));
  assert.equal(await store.one("SELECT * FROM split_entitlements"), undefined);
  assert.equal(await store.one("SELECT * FROM split_billing_retries"), undefined);
});

test("customer.deleted cancels pending recovery despite a stale active Polar response", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { store, polar, hosted, worker, send, workspace, customer } = await fixture(t);
  await send();
  const w = await workspace();
  const lookup = t.mock.method(polar.api.customers, "getStateExternal", async () => { throw new Error(); });
  t.mock.timers.tick(halfDay);
  assert.equal(await hosted.refresh(), 1);
  assert.deepEqual(lookup.mock.calls[0].arguments, ["w", { timeout: 5 }]);
  assert(await store.one("SELECT * FROM split_billing_retries"));
  lookup.mock.restore();
  const stale = polar.signed(customer);
  const { headers } = polar.signed(customer);
  const body = JSON.stringify({ type: "customer.deleted", data: { id: customer.id, external_id: "w" } });
  headers["webhook-signature"] = "v1," + createHmac("sha256", polar.secret)
    .update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${body}`).digest("base64");
  await send({ body, headers });
  await assert.rejects(send({ body, headers }), refused(409));
  await assert.rejects(send(stale), refused(409));
  await assert.rejects(send(), refused(409));
  await assert.rejects(worker.verify(w), refused(402));
  assert.equal(await store.one("SELECT * FROM split_billing_retries"), undefined);
  t.mock.timers.tick(halfDay);
  assert.equal(await hosted.refresh(), 0);
});

test("each due batch is bounded and the timer drains its last lookup before stopping", async t => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.now() });
  const { store, polar, hosted, send, customer, sub } = await fixture(t);
  for (let i = 0; i < 11; i++) {
    const id = "team" + i;
    await store.run("INSERT INTO workspaces(id,name) VALUES(?,?)", id, id);
    const paid = { ...customer, id: "customer" + i, external_id: id, active_subscriptions: [{ ...sub, id: "sub" + i }] };
    polar.customers.set(id, paid);
    await send(polar.signed(paid));
  }
  t.mock.timers.tick(halfDay - 1000);
  assert.equal(await hosted.refresh(), 0);
  t.mock.timers.tick(1000);
  const stop = hosted.startRefresh();
  assert.equal(await hosted.refresh(), 10);
  const started = Promise.withResolvers(), read = Promise.withResolvers();
  const calls = t.mock.method(polar.api.customers, "getStateExternal", async id => {
    started.resolve();
    await read.promise;
    return polar.customers.get(id);
  });
  t.mock.timers.tick(60_000);
  await started.promise;
  t.mock.timers.tick(60_000);
  let drained = false;
  const closing = stop().then(() => { drained = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(drained, false);
  read.resolve();
  await closing;
  assert.equal(calls.mock.callCount(), 1);
  assert.equal(await hosted.refresh(), 0);
  t.mock.timers.tick(halfDay);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.mock.callCount(), 1);
});
