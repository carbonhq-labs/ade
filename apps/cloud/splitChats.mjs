import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { now, requireThat } from "./plans.mjs";

export const chatSchema = `CREATE TABLE IF NOT EXISTS split_chats(
  machine TEXT PRIMARY KEY REFERENCES machines ON DELETE CASCADE, payload BYTEA NOT NULL
);`;

export function splitChats(store, secret) {
  const key = hkdfSync("sha256", secret, "", "carbon/desktop-chat/v1", 32);
  const binding = m => Buffer.from(JSON.stringify([m.workspace, m.project, m.creator, m.id, m.session]));

  async function capture(m, driver) {
    const chat = await driver.chat(m);
    requireThat(chat.session === m.session && Array.isArray(chat.messages), "Conversation unavailable.", 503);
    const messages = [];
    let remaining = 128 * 1024;
    for (const { role, text } of chat.messages.toReversed()) {
      if (!["assistant","user","system"].includes(role) || typeof text !== "string") continue;
      if (remaining <= 0 || messages.length >= 60) break;
      messages.unshift({ role, text: text.length > remaining ? text.slice(0, remaining) + "…" : text });
      remaining -= text.length;
    }
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(binding(m));
    const body = cipher.update(JSON.stringify({ messages, working: !!chat.working, updated: now() }));
    const end = cipher.final();
    await store.run(`INSERT INTO split_chats(machine,payload) VALUES(?,?)
      ON CONFLICT(machine) DO UPDATE SET payload=excluded.payload`, m.id, Buffer.concat([nonce, cipher.getAuthTag(), body, end]));
  }

  async function read(m) {
    const row = await store.one("SELECT payload FROM split_chats WHERE machine=?", m.id);
    if (!row) return { tasks: [], messages: [], working: false, pending: true };
    const bytes = row.payload;
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(binding(m));
    cipher.setAuthTag(bytes.subarray(12, 28));
    const chat = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
    return { ...chat, tasks: [], stale: m.state !== "running" || chat.updated < now() - 20 };
  }
  return { capture, read };
}
