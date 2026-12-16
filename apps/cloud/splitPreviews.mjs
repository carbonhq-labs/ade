import { randomUUID } from "node:crypto";
import { checkPort } from "./machineTools.mjs";
import { Refusal, requireThat } from "./plans.mjs";
import { previews } from "./previews.mjs";

export const previewGrantSchema = `
  CREATE TABLE IF NOT EXISTS hosted_preview_grants(
    preview TEXT PRIMARY KEY REFERENCES port_previews(id) ON DELETE CASCADE,
    handoff TEXT NOT NULL REFERENCES hosted_handoffs(grant_id) ON DELETE CASCADE,
    revision TEXT NOT NULL
  );`;

export function checkPreviewDomain({ url, previewDomain }) {
  const api = new URL(url);
  const suffix = host => host.split(".").slice(-2).join(".");
  requireThat(api.protocol === "https:" && api.origin === url && !api.hostname.endsWith(".") &&
    typeof previewDomain === "string" && previewDomain.length <= 220 &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(previewDomain) &&
    suffix(api.hostname) !== suffix(previewDomain), "Use a dedicated HTTPS preview domain outside the API site.", 503);
}

export function hostedPreviews({ config, store, fleet, driver, environment, guard, access }) {
  requireThat(config.delivery === true && typeof driver?.previewPort === "function" &&
    typeof guard === "function" && typeof access === "function", "Private previews are disabled.", 503);
  checkPreviewDomain(config);
  const guarded = {
    async access(workspace, uid, id, ownerOnly) {
      await guard();
      const m = await access(workspace, uid, id, ownerOnly);
      requireThat(m.kind === "task" && m.audience === "private" &&
        (m.creator === uid || (!ownerOnly && m.handoffGrant)), "Preview unavailable.", 403);
      return m;
    },
    async requireSettled(id) {
      await guard();
      await fleet.requireSettled(id);
    },
    async touch(id) {
      await guard();
      await fleet.touch(id);
    },
  };
  const sharing = {
    async scope(m, p, uid) {
      const row = await store.one(`SELECT g.handoff,g.revision,h.recipient FROM hosted_preview_grants g
        JOIN hosted_handoffs h ON h.grant_id=g.handoff WHERE g.preview=? AND h.machine=?`, p.id, m.id);
      if (row && (m.creator === uid || (row.recipient === uid && row.handoff === m.handoffGrant))) {
        return `${row.handoff}:${row.revision}`;
      }
      return null;
    },
    change(m, p, shared, grant) {
      return store.atomic(async () => {
        await store.one("SELECT id FROM machines WHERE id=?" + store.lock, m.id);
        await guard();
        if (shared) {
          const handoff = await store.one("SELECT grant_id,recipient FROM hosted_handoffs WHERE machine=?", m.id);
          requireThat(handoff, "Hand this task to a teammate before sharing the preview.", 409);
          requireThat(grant === handoff.grant_id, "The handoff changed. Refresh before sharing.", 409);
          const guest = await guarded.access(m.workspace, handoff.recipient, m.id, false);
          requireThat(guest.handoffGrant === grant, "The handoff changed. Try again.", 409);
        }
        await store.run("DELETE FROM hosted_preview_grants WHERE preview=?", p.id);
        if (!shared) return;
        await store.run("INSERT INTO hosted_preview_grants(preview,handoff,revision) VALUES(?,?,?)",
          p.id, grant, randomUUID());
      });
    },
  };
  async function previewPort(m, port) {
    await guard();
    try {
      const local = await driver.previewPort(m, port);
      checkPort(local);
      return local;
    } catch {
      throw new Refusal(502, "Couldn’t reach the preview server.");
    }
  }
  return previews({ domain: config.previewDomain, url: config.url, store, fleet: guarded,
    driver: { previewPort }, environment, sharing });
}
