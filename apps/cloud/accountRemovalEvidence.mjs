import { createPublicKey, verify } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { requireThat } from "./plans.mjs";

export function checkCleanup(key, billingKey, evidence, expected, fleet, at, stopped) {
  const { statement, signature } = evidence ?? {};
  const format = { type: "spki", format: "der" };
  const signer = createPublicKey({ ...format, key: Buffer.from(key, "base64") });
  requireThat(signer.asymmetricKeyType === "ed25519" && signer.export(format).toString("base64") === key &&
    key !== billingKey && typeof signature === "string" && /^[a-f0-9]{128}$/.test(signature) && statement &&
    verify(null, Buffer.from(JSON.stringify(statement)), signer, Buffer.from(signature, "hex")),
  "Require independent signed cleanup evidence.");

  const { inventory, ...scope } = statement;
  requireThat(isDeepStrictEqual(scope, {
    purpose: "carbon/hosted-account-removal/v1", ...expected,
    billingClosed: true, credentialsRevoked: true, disksDeleted: true,
  }), "Cleanup evidence does not cover this account.");
  requireThat(inventory?.deployment === expected.deployment && inventory.complete === true &&
    Array.isArray(inventory.items) && Number.isSafeInteger(inventory.capturedAt) &&
    inventory.capturedAt > (stopped ?? 0) && inventory.capturedAt >= at - 120 && inventory.capturedAt <= at,
  "Require a fresh complete provider inventory after shutdown.");

  const providers = new Set();
  const remaining = new Map();
  for (const { id, provider, state, owned } of fleet) {
    requireThat(/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) &&
      (state === "deleted" ? provider === null :
        state === "stopped" && typeof provider === "string" && /^bx_\w+$/.test(provider) && !providers.has(provider)),
    "Ambiguous fleet allocation.");
    if (provider) {
      providers.add(provider);
      if (!owned) remaining.set(provider, id);
    }
  }
  for (const { id, machine, state } of inventory.items) {
    requireThat(state === "stopped" && remaining.has(id) && remaining.get(id) === machine,
      "Unexpected, duplicate or unresolved provider disk.");
    remaining.delete(id);
  }
  requireThat(remaining.size === 0, "Missing provider disk for another account.");
}
