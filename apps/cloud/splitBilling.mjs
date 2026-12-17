import { createHmac, createPrivateKey, createPublicKey, createSecretKey, randomUUID, sign, timingSafeEqual, verify } from "node:crypto";
import { webhooks } from "@polar-sh/sdk/2026-10";
import { liveCheckout, liveSubscription, polarId } from "./billing.mjs";
import { now, plans, Refusal, requireThat } from "./plans.mjs";
import { hash } from "./store.mjs";

export const splitBillingSchema = `
  CREATE TABLE IF NOT EXISTS split_billing_receipts(
    digest TEXT PRIMARY KEY, received INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS split_deleted_customers(
    digest TEXT PRIMARY KEY, received INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS split_entitlements(
    workspace TEXT PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE,
    product TEXT NOT NULL, verified INTEGER NOT NULL, proof TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS split_billing_retries(
    workspace TEXT PRIMARY KEY REFERENCES workspaces ON DELETE CASCADE,
    subscription TEXT NOT NULL, attempt INTEGER NOT NULL, due INTEGER NOT NULL, proof TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS split_billing_retry_due ON split_billing_retries(due);
  CREATE INDEX IF NOT EXISTS split_entitlement_verified ON split_entitlements(verified);
  CREATE INDEX IF NOT EXISTS split_entitlement_expiry ON workspaces(expires) WHERE expires IS NOT NULL;`;

const day = 86400;
const refreshAfter = day / 2;
const delays = [60, 300, 900, 3600];
const neverRetry = 0x7fffffff;
const identifier = value => typeof value === "string" && /^[\w-]{1,128}$/.test(value);
const seconds = date => typeof date === "string" ? Math.floor(Date.parse(date) / 1000) : NaN;

export class DuplicateDelivery extends Refusal {
  constructor(committed) {
    super(409, "Polar delivery already processed.");
    this.committed = committed;
  }
}

function proofKeys(value, secret) {
  const invalid = new Error("Configure a separate billing proof key.");
  if (typeof value === "string") {
    const key = createSecretKey(value);
    if (key.symmetricKeySize < 32 || value === secret) throw invalid;
    const mac = data => createHmac("sha256", key).update(data).digest("hex");
    return { sign: mac, valid: (data, proof) => /^[0-9a-f]{64}$/.test(proof) &&
      timingSafeEqual(Buffer.from(proof), Buffer.from(mac(data))) };
  }
  function decode(encoded, type) {
    if (typeof encoded !== "string" || encoded === secret) throw invalid;
    const options = { format: "der", type };
    const parse = type === "spki" ? createPublicKey : createPrivateKey;
    const key = parse({ ...options, key: Buffer.from(encoded, "base64") });
    if (key.asymmetricKeyType !== "ed25519" || key.export(options).toString("base64") !== encoded) throw invalid;
    return key;
  }
  const pub = decode(value?.publicKey, "spki");
  const priv = value.privateKey === undefined ? null : decode(value.privateKey, "pkcs8");
  if (priv && !createPublicKey(priv).equals(pub)) throw invalid;
  return {
    sign: priv && (data => sign(null, data, priv).toString("hex")),
    valid: (data, proof) => /^[0-9a-f]{128}$/.test(proof) && verify(null, data, pub, Buffer.from(proof, "hex")),
  };
}

function paidData(w, product, verified, boatBinding) {
  const domain = boatBinding ? `carbon/boat-billing/v1:${boatBinding}` : "carbon/split-billing/v1";
  return Buffer.from(JSON.stringify([domain, w.id, w.customer, w.subscription,
    w.plan, product, w.period, w.expires, verified]));
}

function retryData(w, { subscription, attempt, due }, boatBinding, origin, product) {
  const domain = attempt === 0 ? `carbon/boat-recovery/v1:${boatBinding}` :
    boatBinding ? `carbon/boat-retry/v1:${boatBinding}` : "carbon/split-retry/v1";
  const fields = [domain, w.id, w.customer, subscription, attempt, due];
  if (origin) fields.push(origin, product);
  return Buffer.from(JSON.stringify(fields));
}

const purchase = checkout => `${checkout.product_id}:${hash(JSON.stringify([checkout.id, checkout.product.prices[0].id]))}`;

export function splitBilling(store, polar, proofSecret, boatBinding) {
  const { api, products, secret, organizationId, live } = polar;
  const keys = proofKeys(proofSecret, secret);
  const canRefresh = keys.sign && typeof api?.customers?.getStateExternal === "function";
  if (!Array.isArray(products) ||
      products.length !== plans.length || new Set(products).size !== plans.length || !products.every(identifier)) {
    throw new Error("Configure one Polar product per plan.");
  }
  if (boatBinding != null) {
    requireThat(typeof boatBinding === "string" && /^[0-9a-f]{64}$/.test(boatBinding) && typeof proofSecret !== "string" && !polar.demo &&
      products.every(polarId) && (keys.sign ? live === true && canRefresh && polarId(organizationId) &&
        typeof secret === "string" && secret.length >= 32 && typeof api?.subscriptions?.get === "function" &&
        typeof api?.checkouts?.get === "function" : !api && !secret && !live),
      "Boat requires separate live billing and verification keys.", 503);
  } else {
    requireThat(!live, "Live billing requires a hosted deployment.", 503);
  }
  function signedPlan(w, { product, verified, proof }, at = now()) {
    const index = plans.findIndex(p => p.id === w.plan);
    if (index >= 0 && products[index] === product && w.period <= verified && verified < w.expires &&
        verified <= at && keys.valid(paidData(w, product, verified, boatBinding), proof)) return plans[index];
  }
  async function verifiedAccess(w) {
    const current = w?.id && await store.one(`SELECT w.*,e.product,e.verified,e.proof
      FROM workspaces w JOIN split_entitlements e ON e.workspace=w.id WHERE w.id=?`, w.id);
    const at = now();
    const plan = current && signedPlan(current, current, at);
    requireThat(plan && at < current.verified + day && at < current.expires &&
      ["customer","subscription","plan","period","expires"].every(field => current[field] === w[field]),
      "A verified paid subscription is required.", 402);
    return { plan, verifiedUntil: Math.min(current.expires, current.verified + day) };
  }
  const verify = async w => (await verifiedAccess(w)).plan;
  function entitlement(customer, sub, at) {
    const plan = plans[products.indexOf(sub?.product_id)];
    if (!plan || !identifier(sub.id) || sub.status !== "active" || sub.currency !== "usd" ||
        sub.amount !== plan.dollars * 100 || sub.recurring_interval !== "month" ||
        (sub.recurring_interval_count !== undefined && sub.recurring_interval_count !== 1)) return;
    const period = seconds(sub.current_period_start);
    const end = seconds(sub.current_period_end);
    const expires = sub.ends_at == null ? end : Math.min(end, seconds(sub.ends_at));
    if (period <= at && at < expires && end - period <= 32 * day) {
      return { id: customer.external_id, customer: customer.id, subscription: sub.id, plan: plan.id,
        product: sub.product_id, period, expires };
    }
  }
  const locked = id => store.one("SELECT * FROM workspaces WHERE id=?" + store.lock, id);
  const audit = (id, action, entry = randomUUID()) =>
    store.run("INSERT INTO workspace_log VALUES(?,?,?,?,?)", entry, id, "polar", action, now());

  async function saveRetry(w, { subscription, origin, product }, attempt = 0, due = neverRetry) {
    const signature = keys.sign(retryData(w, { subscription, attempt, due }, boatBinding, origin, product));
    await store.run("INSERT INTO split_billing_retries VALUES(?,?,?,?,?)",
      w.id, subscription, attempt, due, origin ? `${signature}.${origin}.${product}` : signature);
  }

  function validRetry(w, row) {
    if (typeof row.proof !== "string") return;
    const [signature, origin, product, extra] = row.proof.split(".");
    if (extra !== undefined || (origin !== undefined && (!live || !products.includes(product) ||
        !/^[a-f0-9-]{36}:[a-f0-9]{64}$/.test(origin)))) return;
    if (row.attempt === 0 && (!origin || row.due !== neverRetry)) return;
    if (keys.valid(retryData(w, row, boatBinding, origin, product), signature)) return { ...row, origin, product };
  }

  async function signedLink(w) {
    const paid = await store.one("SELECT * FROM split_entitlements WHERE workspace=?", w.id);
    const retry = (!paid || live) && await store.one("SELECT * FROM split_billing_retries WHERE workspace=?", w.id);
    if (paid) {
      if (!signedPlan(w, paid)) return null;
      const marker = retry?.attempt === 0 && validRetry(w, retry);
      const origin = marker && marker.subscription === w.subscription && marker.product === paid.product ? marker.origin : undefined;
      return { subscription: w.subscription, attempt: 0, proof: paid.proof, product: paid.product, origin };
    }
    if (!retry || retry.attempt === 0) return;
    return w.subscription === null && w.plan === null && w.period === null && w.expires === null
      ? validRetry(w, retry) ?? null : null;
  }

  async function revoke(w, { error, link, entry, inactive = false } = {}) {
    await store.run("UPDATE workspaces SET subscription=NULL,plan=NULL,period=NULL,expires=NULL WHERE id=?", w.id);
    await store.run("DELETE FROM split_entitlements WHERE workspace=?", w.id);
    const keepMarker = live && !link && !w.subscription && !w.checkout && (inactive || error);
    await store.run("DELETE FROM split_billing_retries WHERE workspace=?" + (keepMarker ? " AND attempt<>0" : ""), w.id);
    if (error && link && !inactive && link.attempt < delays.length) {
      await saveRetry(w, link, link.attempt + 1, now() + delays[link.attempt]);
    } else if (link?.origin && !link.origin.startsWith(link.product + ":")) {
      await saveRetry(w, link);
    }
    if (error) await audit(w.id, "Could not verify subscription");
    else await audit(w.id, "Revoked subscription", entry);
    return error;
  }

  async function checkoutPlan(w, grant, subscription, checkout) {
    const row = !w.checkout && await store.one("SELECT * FROM split_billing_retries WHERE workspace=? AND attempt=0", w.id);
    if (!row) return checkout.product_id === grant.product && checkout.product.prices[0].id === subscription.prices[0].id;
    const marker = validRetry(w, row);
    return !w.subscription && !w.plan && w.period === null && w.expires === null && w.customer === grant.customer &&
      marker?.subscription === grant.subscription && marker.origin === purchase(checkout) &&
      (marker.product === grant.product || checkout.product_id === grant.product) &&
      checkout.products.find(p => p.id === grant.product)?.prices[0].id === subscription.prices[0].id;
  }

  async function lookup(w, link, signal) {
    const options = signal ? { timeout: 5, signal } : { timeout: 5 };
    let customer;
    try {
      signal?.throwIfAborted();
      customer = await api.customers.getStateExternal(w.id, options);
      signal?.throwIfAborted();
      if (!live || customer?.organization_id !== organizationId || customer.external_id !== w.id ||
          customer.deleted_at != null || !Array.isArray(customer.active_subscriptions) ||
          customer.active_subscriptions.length !== 1) return { customer };
      const [state] = customer.active_subscriptions;
      if (!polarId(state?.id) || !entitlement(customer, state, now())) return { customer };
      const subscription = await api.subscriptions.get(state.id, options);
      signal?.throwIfAborted();
      const checkoutId = w.checkout ?? (w.customer === customer.id ? subscription?.checkout_id : null);
      const checkout = !link && polarId(checkoutId) && await api.checkouts.get(checkoutId, options);
      signal?.throwIfAborted();
      return { customer, subscription, checkout };
    } catch (error) {
      if (!customer && error?.statusCode === 404) return { deleted: true };
      return { error: new Refusal(502, "Polar verification unavailable.") };
    }
  }

  async function reconcile(w, customerId, { customer, subscription, checkout, deleted, error }, link, entry) {
    const id = w.id;
    if (deleted) return revoke(w, { entry });
    if (error) return revoke(w, { error, link });
    if (!identifier(customer?.id) || customer.external_id !== id || customer.id !== customerId ||
        (w.customer !== null && w.customer !== customer.id) ||
        (live && (!polarId(customer.id) || customer.organization_id !== organizationId))) {
      return revoke(w, { error: new Refusal(409, "Customer mismatch.") });
    }
    const at = now();
    if (customer.deleted_at != null || !Array.isArray(customer.active_subscriptions)) return revoke(w, { entry });
    const grants = customer.active_subscriptions.map(sub => entitlement(customer, sub, at)).filter(Boolean);
    if (grants.length !== 1 || (live && customer.active_subscriptions.length !== 1)) {
      return revoke(w, { entry, link, inactive: true });
    }
    const [grant] = grants;
    if (live) {
      if (!liveSubscription(subscription, customer, customer.active_subscriptions[0], polar)) {
        const same = link?.subscription === grant.subscription && subscription?.id === grant.subscription;
        return revoke(w, { error: new Refusal(409, "Subscription mismatch."), link: same ? link : undefined, inactive: true });
      }
      if (!link && (!liveCheckout(checkout, polar) || checkout.status !== "succeeded" ||
          checkout.metadata?.carbon_binding !== boatBinding ||
          checkout.id !== subscription.checkout_id || (w.checkout && checkout.id !== w.checkout) ||
          checkout.customer_id !== customer.id || checkout.external_customer_id !== id ||
          (checkout.subscription_id != null && checkout.subscription_id !== grant.subscription) ||
          !await checkoutPlan(w, grant, subscription, checkout))) {
        return revoke(w, { error: new Refusal(409, "Checkout mismatch.") });
      }
    }
    if ((link && grant.subscription !== link.subscription) ||
        await store.one("SELECT 1 FROM workspaces WHERE id!=? AND (customer=? OR subscription=?)",
          id, grant.customer, grant.subscription)) return revoke(w, { error: new Refusal(409, "Subscription mismatch.") });
    await store.run(`UPDATE workspaces SET customer=?,subscription=?,plan=?,period=?,expires=?,checkout=NULL WHERE id=?`,
      grant.customer, grant.subscription, grant.plan, grant.period, grant.expires, id);
    await store.run(`INSERT INTO split_entitlements VALUES(?,?,?,?) ON CONFLICT(workspace) DO UPDATE SET
      product=excluded.product,verified=excluded.verified,proof=excluded.proof`,
      id, grant.product, at, keys.sign(paidData(grant, grant.product, at, boatBinding)));
    await store.run("DELETE FROM split_billing_retries WHERE workspace=?", id);
    const origin = live && !link ? purchase(checkout) : link?.origin;
    if (origin) await saveRetry(grant, { ...grant, origin });
    await audit(id, "Verified paid subscription", entry);
  }

  async function webhook(body, headers) {
    requireThat(canRefresh && secret, "Billing deliveries are disabled.", 403);
    const normalized = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
    const event = await webhooks.validateEvent(body, normalized, secret).catch(() => {
      throw new Refusal(400, "Invalid Polar delivery.");
    });
    requireThat(identifier(normalized["webhook-id"]), "Invalid Polar delivery.");
    const digest = hash(normalized["webhook-id"]);
    const signal = live ? AbortSignal.timeout(7000) : undefined;
    const entry = live ? createHmac("sha256", secret)
      .update(JSON.stringify(["carbon/polar-delivery/v1", boatBinding, digest, body])).digest("hex") : undefined;
    const ignored = async () => {
      if (entry) await audit(null, "No linked subscription", entry);
    };
    const failure = await store.atomic(async () => {
      signal?.throwIfAborted();
      if (live && store.postgres) await store.run("SET LOCAL lock_timeout='1500ms'");
      const receipt = await store.run("INSERT INTO split_billing_receipts VALUES(?,?) ON CONFLICT DO NOTHING", digest, now());
      if (!receipt.changes) {
        const probe = entry && await store.run(
          "INSERT INTO workspace_log VALUES(?,NULL,'polar','Duplicate delivery',?) ON CONFLICT DO NOTHING", entry, now());
        throw new DuplicateDelivery(probe?.changes === 0);
      }
      if (!["customer.state_changed","customer.deleted"].includes(event.type)) return ignored();
      const external = event.data?.external_id;
      const customerId = event.data?.id;
      const byCustomer = live && event.type === "customer.deleted" && external == null;
      if (!byCustomer && !identifier(external)) return ignored();
      if (live && (event.data?.organization_id !== organizationId || !polarId(customerId))) {
        return new Refusal(409, "Customer mismatch.");
      }
      const customerGuard = hash(JSON.stringify(["polar-customer", organizationId, customerId]));
      if (live && store.postgres) {
        await store.one("SELECT pg_advisory_xact_lock(hashtextextended(?,0))", customerGuard);
      }
      const w = byCustomer ? await store.one("SELECT * FROM workspaces WHERE customer=?" + store.lock, customerId)
        : await locked(external);
      if (!w) {
        if (live && event.type === "customer.deleted") {
          await store.run("INSERT INTO split_deleted_customers VALUES(?,?) ON CONFLICT DO NOTHING", customerGuard, now());
        }
        return ignored();
      }
      const id = w.id;
      if (!identifier(customerId)) return new Refusal(400, "Invalid Polar customer.");
      const deleted = hash(JSON.stringify([id, customerId]));
      if (event.type === "customer.deleted") {
        if (w.customer && w.customer !== customerId) return new Refusal(409, "Customer mismatch.");
        await store.run("INSERT INTO split_deleted_customers VALUES(?,?) ON CONFLICT DO NOTHING", deleted, now());
        return revoke(w, { entry });
      }
      if (await store.one("SELECT 1 FROM split_deleted_customers WHERE digest IN (?,?)", deleted, customerGuard)) {
        return new Refusal(409, "Deleted Polar customer.");
      }
      let link = live && customerId === w.customer ? await signedLink(w) : undefined;
      signal?.throwIfAborted();
      const state = await lookup(w, link, signal);
      if (live && !w.subscription && !link && state.error && (w.checkout || w.customer === customerId)) throw state.error;
      if (live && w.checkout && !w.subscription && !link) {
        const active = event.data.active_subscriptions?.some(sub => sub.status === "active");
        requireThat(!state.deleted && !(active && !state.customer?.active_subscriptions?.length) &&
          !["open","confirmed"].includes(state.checkout?.status), "Checkout is still processing.", 409);
      }
      if (!live && state.error && customerId === w.customer) link = await signedLink(w);
      return reconcile(w, customerId, state, link, entry);
    });
    if (failure) throw failure;
  }

  async function batch() {
    const at = now();
    const due = await store.all(`SELECT workspace,proof,verified + ${refreshAfter} AS due
      FROM split_entitlements WHERE verified<=?
      UNION ALL SELECT e.workspace,e.proof,w.expires FROM workspaces w JOIN split_entitlements e ON e.workspace=w.id
        WHERE w.expires<=? AND e.verified>?
      UNION ALL SELECT workspace,proof,due FROM split_billing_retries WHERE attempt>0 AND due<=?
      ORDER BY due,workspace LIMIT 10`, at - refreshAfter, at, at - refreshAfter, at);
    let processed = 0;
    for (const { workspace: id, proof } of due) {
      const before = await store.one("SELECT * FROM workspaces WHERE id=?", id);
      if (!before) continue;
      const previous = await signedLink(before);
      const state = previous?.proof === proof && await lookup(before, previous);
      await store.atomic(async () => {
        const w = await locked(id);
        if (!w) return;
        const link = await signedLink(w);
        if (link === null) return revoke(w);
        if (!state || link?.proof !== proof) return;
        await reconcile(w, w.customer, state, link);
        processed++;
      });
    }
    return processed;
  }

  let running;
  async function refresh() {
    requireThat(canRefresh, "Billing refresh is disabled.", 403);
    running ??= batch().finally(() => { running = undefined; });
    return running;
  }
  function startRefresh() {
    requireThat(canRefresh, "Billing refresh is disabled.", 403);
    const tick = () => refresh().catch(() => console.warn("Billing refresh failed."));
    tick();
    const timer = setInterval(tick, 60_000);
    timer.unref();
    return async () => {
      clearInterval(timer);
      await running;
    };
  }
  return { webhook, verify, verifiedAccess, refresh, startRefresh };
}
