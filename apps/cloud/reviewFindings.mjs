import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { field, requireThat } from "./plans.mjs";

export const findingSchema = `
  CREATE TABLE IF NOT EXISTS review_findings(
    id TEXT PRIMARY KEY, project TEXT NOT NULL REFERENCES projects ON DELETE CASCADE, pr INTEGER NOT NULL,
    sha TEXT NOT NULL, status TEXT NOT NULL, posted INTEGER NOT NULL, updated BIGINT NOT NULL, data TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS finding_history ON review_findings(project,updated);
  CREATE INDEX IF NOT EXISTS finding_pr ON review_findings(project,pr,updated);`;

const severity = { low: 1, medium: 2, high: 3 };

function comment(id, { path, line, side, category, severity, confidence, body }) {
  const text = body.replaceAll("@", "@\u200b").replaceAll("<!--", "&lt;!--");
  return { path, line, side, body: `**${severity} · ${category} · ${confidence}**\n\n${text}\n\n<!-- carbon-finding:${id} -->` };
}

export function reviewFindings(store, authSecret) {
  const { all, run } = store;
  const key = hkdfSync("sha256", authSecret, "", "carbon/review-findings/v1", 32);
  const identity = hkdfSync("sha256", authSecret, "", "carbon/review-fingerprint/v1", 32);
  const aad = (id, project, pr, sha) => Buffer.from(JSON.stringify([id, project, pr, sha]));
  function encode(id, project, pr, sha, finding) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(id, project, pr, sha));
    const body = Buffer.concat([cipher.update(JSON.stringify(finding)), cipher.final()]);
    return Buffer.concat([nonce, cipher.getAuthTag(), body]).toString("base64");
  }
  function decode({ id, project, pr, sha, data, status, posted }) {
    const bytes = Buffer.from(data, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(aad(id, project, pr, sha));
    cipher.setAuthTag(bytes.subarray(12, 28));
    const finding = JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString());
    return { ...finding, id, pr, sha, status, posted: posted === 1, ...(posted === 2 && { unconfirmed: true }) };
  }
  async function list(project, pr) {
    const filter = pr === undefined ? [] : [pr];
    const rows = await all(`SELECT * FROM review_findings WHERE project=?${filter.length ? " AND pr=?" : ""}
      ORDER BY updated DESC,id LIMIT 200`, project, ...filter);
    return rows.map(decode);
  }
  async function triage(project, id, status) {
    requireThat(["open", "resolved", "irrelevant"].includes(status), "Choose a finding status.");
    const result = await run("UPDATE review_findings SET status=? WHERE project=? AND id=?", status, project, field(id, "finding"));
    requireThat(result.changes, "Finding not found.", 404);
  }
  async function prepare(project, pr, sha, findings, config = {}) {
    const threshold = severity[config.threshold] ?? severity.medium;
    const eligible = f => severity[f.severity] >= threshold && (f.confidence === "confirmed" || config.investigate === true);
    const ranked = [...findings].sort((a, b) => Number(eligible(b)) - Number(eligible(a)) ||
      severity[b.severity] - severity[a.severity] || Number(b.confidence === "confirmed") - Number(a.confidence === "confirmed"));
    const unique = new Map();
    for (const f of ranked) {
      const text = f.body.trim().toLowerCase().replace(/\s+/g, " ").replace(/\bline \d+\b/g, "line").replace(/[.!]$/, "");
      const id = createHmac("sha256", identity).update(JSON.stringify([project, pr, f.path, text])).digest("hex");
      if (!unique.has(id)) unique.set(id, f);
    }
    if (!unique.size) return [];
    const updated = Date.now();
    const values = [...unique].map(([id, f]) => [id, project, pr, sha, updated, encode(id, project, pr, sha, f)]);
    const regression = "review_findings.status='resolved' AND review_findings.sha<>excluded.sha AND review_findings.posted<>2";
    const rows = await all(`INSERT INTO review_findings(id,project,pr,sha,updated,data,status,posted)
      VALUES ${values.map(() => "(?,?,?,?,?,?,'open',0)").join(",")}
      ON CONFLICT(id) DO UPDATE SET sha=excluded.sha,updated=excluded.updated,data=excluded.data,
        status=CASE WHEN ${regression} THEN 'open' ELSE review_findings.status END,
        posted=CASE WHEN ${regression} THEN 0 ELSE review_findings.posted END
      RETURNING id,status,posted`, ...values.flat());
    const pending = new Set(rows.filter(row => row.status === "open" && !row.posted).map(row => row.id));
    return [...unique].filter(([id, f]) => pending.has(id) && eligible(f)).slice(0, 40).map(([id, f]) => comment(id, f));
  }
  async function published(project, pr, sha, comments, state = "confirmed") {
    const value = { confirmed: 1, pending: 2, rejected: 0 }[state];
    const ids = comments.map(c => c.body.match(/\n\n<!-- carbon-finding:([a-f0-9]{64}) -->$/)?.[1]).filter(Boolean);
    if (ids.length) await run(`UPDATE review_findings SET posted=? WHERE project=? AND pr=? AND sha=?
      AND id IN (${ids.map(() => "?").join(",")})`, value, project, pr, sha, ...ids);
  }
  return { list, triage, prepare, published };
}
