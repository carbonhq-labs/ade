import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { requireThat } from "./plans.mjs";

export const providers = ["anthropic", "openai", "xai", "mistral", "vercel", "github"];
export const agents = {
  claude_code: ["anthropic"],
  codex: ["openai"],
  grok: ["xai"],
  vibe: ["mistral"],
  pi: ["anthropic", "openai"],
  fx: ["vercel"],
};

export async function connections(store, secret) {
  const encryptionKey = hkdfSync("sha256", secret, "", "carbon/provider/v1", 32);
  if (store.initializeSchema) await store.exec(`CREATE TABLE IF NOT EXISTS provider_connections(
    owner TEXT REFERENCES "user"(id) ON DELETE CASCADE, provider TEXT NOT NULL,
    nonce ${store.postgres ? "BYTEA" : "BLOB"} NOT NULL, ciphertext ${store.postgres ? "BYTEA" : "BLOB"} NOT NULL, tag ${store.postgres ? "BYTEA" : "BLOB"} NOT NULL, PRIMARY KEY(owner,provider)
  )`);
  async function save(owner, provider, value, verify, insertOnly = false) {
    requireThat(providers.includes(provider), "Unknown provider.");
    requireThat(typeof value === "string" && /^[!-~]{16,512}$/.test(value), "Enter a valid key.");
    if (provider === "anthropic") requireThat(/^sk-ant-api/.test(value), "Use an Anthropic API key.");
    await verify?.(provider, value);
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", encryptionKey, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([owner, provider])));
    const data = Buffer.concat([cipher.update(value), cipher.final()]);
    const conflict = insertOnly ? "DO NOTHING" : "DO UPDATE SET nonce=excluded.nonce, ciphertext=excluded.ciphertext, tag=excluded.tag";
    const result = await store.run(`INSERT INTO provider_connections VALUES(?,?,?,?,?) ON CONFLICT(owner,provider) ${conflict}`,
      owner, provider, nonce, data, cipher.getAuthTag());
    requireThat(result.changes, "The connection changed. Refresh and try again.", 409);
    return nonce.toString("hex");
  }
  async function read(owner, provider, version) {
    const row = await store.one("SELECT * FROM provider_connections WHERE owner=? AND provider=?", owner, provider);
    if (version && (!row || Buffer.from(row.nonce).toString("hex") !== version)) return null;
    return decode(owner, provider, row);
  }
  function decode(owner, provider, row) {
    if (!row) return null;
    try {
      const decipher = createDecipheriv("aes-256-gcm", encryptionKey, row.nonce);
      decipher.setAAD(Buffer.from(JSON.stringify([owner, provider])));
      decipher.setAuthTag(row.tag);
      return Buffer.concat([decipher.update(row.ciphertext), decipher.final()]).toString();
    } catch {
      return null;
    }
  }
  return {
    save, read,
    versions: async owner => Object.fromEntries((await store.all("SELECT * FROM provider_connections WHERE owner=?", owner))
      .filter(row => decode(owner, row.provider, row)).map(row => [row.provider, Buffer.from(row.nonce).toString("hex")])),
    remove: (owner, provider) => store.run("DELETE FROM provider_connections WHERE owner=? AND provider=?", owner, provider),
  };
}
