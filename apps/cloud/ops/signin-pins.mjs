import { generateKeyPairSync, randomUUID } from "node:crypto";

const { publicKey } = generateKeyPairSync("ed25519");
console.log("CARBON_SPLIT_PROFILE=signin");
console.log("CARBON_BOAT_DELIVERY=1");
console.log("CARBON_BOAT_PREVIEW_DOMAIN=disabled.preview.invalid");
console.log("CARBON_BOAT_PROOF_PUBLIC_KEY=" + publicKey.export({ type: "spki", format: "der" }).toString("base64"));
for (const field of ["POLAR_ORGANIZATION", "PLUS_PRODUCT", "PRO_PRODUCT", "MAX_PRODUCT"]) {
  console.log(`CARBON_BOAT_${field}=${randomUUID()}`);
}
