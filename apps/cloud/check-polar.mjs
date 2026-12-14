import { createPolar } from "@polar-sh/sdk/2026-10";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { plans } from "./plans.mjs";
import { billing } from "./billing.mjs";
import { open, secret } from "./store.mjs";

const api = createPolar({ accessToken: process.env.POLAR_ACCESS_TOKEN, environment: "sandbox" });
const products = [];
const store = open(":memory:");
const url = "http://localhost:4732";
let redirect;
try {
  for (const plan of plans) {
    const { items } = await api.products.list({ query: plan.name, is_archived: false });
    const product = items.find(p => p.name === plan.name && p.recurring_interval === "month" && p.recurring_interval_count === 1 &&
      p.prices.some(price => price.price_currency === "usd" && price.price_amount === plan.dollars * 100)) ??
      await api.products.create({ name: plan.name, recurring_interval: "month",
        prices: [{ amount_type: "fixed", price_currency: "usd", price_amount: plan.dollars * 100 }] });
    products.push(product.id);
    console.log(`POLAR_${plan.id.toUpperCase()}_PRODUCT=${product.id}`);
  }
  store.db.exec("CREATE TABLE user(id TEXT PRIMARY KEY); INSERT INTO user VALUES('test')");
  await store.initialize();
  const { id } = await store.create("Test", "test");
  const client = billing(store, { api, products, secret: secret() }, url);
  let link;
  for (const plan of [...plans].reverse()) {
    link = (await client.checkout(id, plan.id)).url;
    console.log(`Verified ${plan.name} at $${plan.dollars}/month`);
  }
  if (process.argv.includes("--checkout")) {
    redirect = createServer((req, res) => {
      if (req.url === "/") return res.writeHead(302, { Location: link }).end();
      res.end("Return to Carbon to check the subscription.");
    });
    redirect.listen(4732, "127.0.0.1");
    await once(redirect, "listening");
    console.log("Open http://127.0.0.1:4732 for the Plus sandbox checkout.");
    for (let i = 0; i < 80; i++) {
      await wait(3000);
      await client.sync(id);
      const w = await store.access(id, "test");
      if (store.active(w)) {
        console.log("Verified active subscription", w.plan);
        await client.portal(w);
        console.log("Verified portal creation");
        break;
      }
    }
    store.paid(await store.access(id, "test"));
  }
} catch (error) {
  console.error("Polar sandbox check failed", error.name, error.statusCode ?? "");
  process.exitCode = 1;
} finally {
  redirect?.close();
  await store.close();
}
