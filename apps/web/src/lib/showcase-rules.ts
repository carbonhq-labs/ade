// The showcase's pure rules, free of imports so `node --test` can load them.

export type Submission = { url: string; name: string; credit?: string };

const NAME_MAX = 60;
const CREDIT_MAX = 40;
const URL_MAX = 200;

const clean = (value: unknown) =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "";

/// One address per page: no query, fragment or trailing slash, so the same
/// project sent twice is recognised.
export function normalizeUrl(raw: string): string | undefined {
  const text = raw.trim();
  if (!text || text.length > URL_MAX) return undefined;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return undefined;
  }
  const host = url.hostname.toLowerCase();
  // A public https site by name. An address literal, a port or a bare host is
  // how a submission would point the capture at something private.
  if (url.protocol !== "https:" || url.port || url.username || url.password) return undefined;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || /^[\d.]+$/.test(host)) return undefined;
  if (/\.(local|localhost|internal|test|invalid|example)$/.test(host)) return undefined;
  return `https://${host}${url.pathname.replace(/\/+$/, "")}`;
}

/// A submission as the form sends it, or the sentence saying what is wrong with it.
export function parseSubmission(input: unknown): Submission | string {
  const { url, name, credit } = (input ?? {}) as Record<string, unknown>;
  const address = typeof url === "string" ? normalizeUrl(url) : undefined;
  if (!address) return "Enter the project's public https address.";
  const title = clean(name);
  if (!title) return "Give the project a name.";
  if (title.length > NAME_MAX) return `Keep the name under ${NAME_MAX} characters.`;
  const maker = clean(credit);
  if (maker.length > CREDIT_MAX) return `Keep the credit under ${CREDIT_MAX} characters.`;
  return { url: address, name: title, ...(maker ? { credit: maker } : {}) };
}

/// Whether a page's response headers let another site frame it.
export function allowsFraming(headers: Headers): boolean {
  if (headers.has("x-frame-options")) return false;
  const ancestors = /frame-ancestors([^;]*)/i.exec(headers.get("content-security-policy") ?? "")?.[1];
  return ancestors === undefined || /(^|\s)(\*|https:)(\s|$)/.test(ancestors);
}
