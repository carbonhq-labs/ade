import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import { boatPolarFixture } from "./boatPolarFixture.mjs";
import { hostedFixture } from "./fixture-hosted.mjs";
import { splitBilling, splitBillingSchema } from "./splitBilling.mjs";
import { billingServer } from "./splitProviders.mjs";
import { hash, now, open } from "./store.mjs";

test("the restricted Postgres billing login can acknowledge a duplicate without reading the audit log",
  { skip: !process.env.CARBON_TEST_PG_SOCKET }, async t => {
    const f = await hostedFixture({ delivery: {}, mail() {} });
    t.after(f.close);
    const id = randomUUID();
    const customer = randomUUID();
    await f.owner.store.run("INSERT INTO workspaces(id,name,customer) VALUES(?,'Studio',?)", id, customer);
    f.polar.customers.set(id, { id: customer, organization_id: f.polar.organizationId });
    const event = f.polar.signed(id, "customer.deleted");
    const send = async () => (await fetch(f.billing + "/polar", { method: "POST", ...event })).status;
    assert.deepEqual(await Promise.all([send(), send()]), [204, 204]);
    assert.equal((await f.owner.store.all("SELECT * FROM workspace_log WHERE workspace=?", id)).length, 1);
  });

async function fixture(t) {
  const store = open(":memory:");
  const servers = [];
  t.after(async () => {
    for (const server of servers) await new Promise(resolve => server.close(resolve));
    await store.close();
  });
  await store.exec(`CREATE TABLE "user"(id TEXT PRIMARY KEY)`);
  await store.initialize();
  await store.exec(splitBillingSchema);
  const polar = boatPolarFixture();
  const binding = hash("hosted");
  const pair = generateKeyPairSync("ed25519");
  const keys = {
    publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
    privateKey: pair.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  };
  const id = randomUUID();
  const checkout = await polar.api.checkouts.create({
    products: polar.products, external_customer_id: id, metadata: { carbon_binding: binding },
    allow_trial: false, allow_discount_codes: false, currency: "usd",
  });
  await store.run("INSERT INTO workspaces(id,name,checkout) VALUES(?,'Studio',?)", id, checkout.id);
  const event = polar.pay(id);
  const customer = polar.customers.get(id);
  const workspace = () => store.one("SELECT * FROM workspaces WHERE id=?", id);
  const billing = () => splitBilling(store, polar, keys, binding);
  async function listen(delivery = true) {
    const server = billingServer({ profile: "boat", delivery }, { billing: billing() });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return async request => {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/polar`, { method: "POST", ...request });
      await response.text();
      return response.status;
    };
  }
  function sign(body, delivery = randomUUID(), time = now()) {
    const signature = createHmac("sha256", polar.secret).update(`${delivery}.${time}.${body}`).digest("base64");
    return { body, headers: { "webhook-id": delivery, "webhook-timestamp": String(time), "webhook-signature": "v1," + signature } };
  }
  return { store, polar, id, customer, event, workspace, billing, listen, sign, send: await listen() };
}

test("only hosted v7 HTTP acknowledges an exact committed redelivery, even across billing instances", async t => {
  const { store, polar, event, billing, listen, sign, send } = await fixture(t);
  const lookup = t.mock.method(polar.api.customers, "getStateExternal");
  const other = await listen();
  assert.deepEqual(await Promise.all([send(event), other(event)]), [204, 204]);
  const id = event.headers["webhook-id"];
  assert.equal(await other(sign(event.body, id, now() - 10)), 204);
  assert.equal(await other(sign(event.body, id, now() - 400)), 400);
  assert.equal(await other({ ...event, body: event.body + " " }), 400);
  const changed = sign(event.body + " ", id);
  assert.equal(await other(changed), 409);
  assert.equal(await other(changed), 409);
  await assert.rejects(billing().webhook(event.body, event.headers), { status: 409 });
  assert.equal(await (await listen(false))(event), 409);
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal((await store.all("SELECT * FROM split_billing_receipts")).length, 1);
  assert.equal((await store.all("SELECT * FROM workspace_log")).length, 1);
});

test("malformed UTF-8 cannot decode to an already signed delivery", async t => {
  const { event, sign, send } = await fixture(t);
  const prefix = event.body.slice(0, -1) + ',"name":"';
  const signed = sign(prefix + '\ufffd"}');
  assert.equal(await send(signed), 204);
  const body = Buffer.concat([Buffer.from(prefix), Buffer.from([0xff]), Buffer.from('"}')]);
  assert.equal(body.toString(), signed.body);
  assert.equal(await send({ ...signed, body }), 400);
});

test("a failed verification or legacy ID-only receipt cannot become a successful duplicate", async t => {
  const { store, polar, id, event, workspace, send } = await fixture(t);
  const legacy = polar.signed(id);
  await store.run("INSERT INTO split_billing_receipts VALUES(?,?)", hash(legacy.headers["webhook-id"]), now());
  assert.equal(await send(legacy), 409);
  const checkout = polar.checkouts.get((await workspace()).checkout);
  const amount = checkout.amount;
  checkout.amount = 1;
  assert.equal(await send(event), 409);
  checkout.amount = amount;
  assert.equal(await send(event), 409);
  assert.equal((await workspace()).plan, null);
  assert.equal(await send(polar.signed(id)), 204);
  const outage = polar.signed(id);
  const read = t.mock.method(polar.api.subscriptions, "get", async () => { throw new Error(); });
  assert.equal(await send(outage), 502);
  read.mock.restore();
  assert.equal(await send(outage), 409);
  assert.equal((await workspace()).plan, null);
  assert.equal((await store.one("SELECT attempt FROM split_billing_retries")).attempt, 1);
});

test("an initial Polar timeout rolls back the receipt; all three reads share one sub-10s deadline", async t => {
  const { store, polar, event, workspace, send } = await fixture(t);
  const controller = new AbortController();
  const timeout = t.mock.method(AbortSignal, "timeout", () => controller.signal);
  const read = t.mock.method(polar.api.customers, "getStateExternal");
  const sub = t.mock.method(polar.api.subscriptions, "get", () => controller.abort());
  const checkout = t.mock.method(polar.api.checkouts, "get");
  assert.equal(await send(event), 502);
  assert.equal(timeout.mock.callCount(), 1);
  assert(timeout.mock.calls[0].arguments[0] > 0 && timeout.mock.calls[0].arguments[0] < 10000);
  for (const method of [read, sub]) assert.equal(method.mock.calls[0].arguments[1].signal, controller.signal);
  assert.equal(checkout.mock.callCount(), 0);
  assert.equal(await store.one("SELECT * FROM split_billing_receipts"), undefined);
  assert.equal((await workspace()).plan, null);
  timeout.mock.restore();
  sub.mock.restore();
  assert.equal(await send(event), 204);
  assert.equal(checkout.mock.calls[0].arguments[1].signal, read.mock.calls[1].arguments[1].signal);
  assert.equal((await workspace()).plan, "plus");
});

test("a signed deletion without an external ID revokes only the linked customer in the pinned organization", async t => {
  const { store, polar, customer, id, event, workspace, send, sign } = await fixture(t);
  assert.equal(await send(event), 204);
  const stale = polar.signed(id);
  const deleted = changes => sign(JSON.stringify({ type: "customer.deleted", data: {
    id: customer.id, organization_id: customer.organization_id, deleted_at: new Date().toISOString(), ...changes,
  } }));
  assert.equal(await send(deleted({ organization_id: randomUUID() })), 409);
  const other = randomUUID();
  const unlinked = deleted({ id: other });
  assert.equal(await send(unlinked), 204);
  assert.equal(await send(unlinked), 204);
  assert.equal((await workspace()).plan, "plus");
  assert.deepEqual((await store.all("SELECT digest FROM split_deleted_customers")).map(row => row.digest),
    [hash(JSON.stringify(["polar-customer", customer.organization_id, other]))]);
  const removal = deleted({ external_id: null });
  assert.equal(await send(removal), 204);
  assert.equal(await send(removal), 204);
  assert.equal((await workspace()).plan, null);
  assert.equal(await store.one("SELECT * FROM split_entitlements"), undefined);
  assert(await store.one("SELECT 1 FROM split_deleted_customers WHERE digest=?", hash(JSON.stringify([id, customer.id]))));
  assert.equal(await send(stale), 409);
  assert.equal((await workspace()).plan, null);
});

test("a deletion before first linkage blocks the late payment even when the customer has no external ID", async t => {
  const { customer, event, workspace, send, sign } = await fixture(t);
  const removal = sign(JSON.stringify({ type: "customer.deleted", data: {
    id: customer.id, organization_id: customer.organization_id,
  } }));
  assert.equal(await send(removal), 204);
  assert.equal(await send(event), 409);
  assert.equal((await workspace()).plan, null);
});

test("an expired budget before lookup cannot revoke a linked subscription or consume the receipt", async t => {
  const { polar, id, event, workspace, send } = await fixture(t);
  assert.equal(await send(event), 204);
  const next = polar.signed(id);
  const timeout = t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
  assert.equal(await send(next), 503);
  assert.equal((await workspace()).plan, "plus");
  timeout.mock.restore();
  assert.equal(await send(next), 204);
});
