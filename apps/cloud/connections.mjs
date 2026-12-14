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

export function connections(store, secret) {
  const encryptionKey = hkdfSync("sha256", secret, "", "carbon/provider/v1", 32);
  store.db.exec(`CREATE TABLE IF NOT EXISTS provider_connections(
    owner TEXT REFERENCES user(id) ON DELETE CASCADE, provider TEXT NOT NULL,
    nonce BLOB NOT NULL, ciphertext BLOB NOT NULL, tag BLOB NOT NULL, PRIMARY KEY(owner,provider)
  )`);
  async function save(owner, provider, value, verify) {
    requireThat(providers.includes(provider), "Unknown provider.");
    requireThat(typeof value === "string" && /^[!-~]{16,512}$/.test(value), "Enter a valid key.");
    if (provider === "anthropic") requireThat(/^sk-ant-api/.test(value), "Use an Anthropic API key.");
    await verify?.(provider, value);
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", encryptionKey, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify([owner, provider])));
    const data = Buffer.concat([cipher.update(value), cipher.final()]);
    store.run("INSERT OR REPLACE INTO provider_connections VALUES(?,?,?,?,?)", owner, provider, nonce, data, cipher.getAuthTag());
    return nonce.toString("hex");
  }
  function read(owner, provider) {
    const row = store.one("SELECT * FROM provider_connections WHERE owner=? AND provider=?", owner, provider);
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
    versions: owner => Object.fromEntries(store.all("SELECT provider, nonce FROM provider_connections WHERE owner=?", owner)
      .filter(row => read(owner, row.provider)).map(row => [row.provider, Buffer.from(row.nonce).toString("hex")])),
    remove: (owner, provider) => store.run("DELETE FROM provider_connections WHERE owner=? AND provider=?", owner, provider),
  };
}
