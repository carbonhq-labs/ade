import { useSyncExternalStore } from "react";

import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";

/// Carbon's own tools a New tab can open. Third-party web apps are not here on
/// purpose: they open by typing their URL.
export const NEW_TAB_TOOLS = [
  "changes", "terminal", "browser", "files", "page", "slides", "design", "docs", "issue", "plan",
] as const;
export type NewTabTool = (typeof NEW_TAB_TOOLS)[number];

/// Pins and order are kept per kind of conversation, never per session: a
/// coding session has a repo and an Atom has none, so each wants its own set.
export type NewTabContext = "session" | "atom" | "board";

export type NewTabLayout = {
  /// Every tool, in the order the menu and the cards draw them.
  order: NewTabTool[];
  pinned: NewTabTool[];
};

const DEFAULT_PINS: Record<NewTabContext, NewTabTool[]> = {
  session: ["changes", "terminal", "page", "files"],
  // An Atom has no repo and no Files, so Browser takes their place.
  atom: ["terminal", "browser", "page"],
  board: ["terminal", "browser", "page", "design"],
};

/// The layout a context starts with, and what Reset to default puts back.
export function defaultLayout(context: NewTabContext): NewTabLayout {
  const pinned = DEFAULT_PINS[context];
  return { order: [...pinned, ...NEW_TAB_TOOLS.filter((tool) => !pinned.includes(tool))], pinned: [...pinned] };
}

/// A stored layout made whole: unknown names dropped, every tool present once,
/// so a build that adds a tool or a hand-edited store never loses one.
export function coerceLayout(raw: unknown, context: NewTabContext): NewTabLayout {
  const fallback = defaultLayout(context);
  if (!raw || typeof raw !== "object") return fallback;
  const known = (list: unknown): NewTabTool[] =>
    Array.isArray(list) ? [...new Set(list.filter((t): t is NewTabTool => NEW_TAB_TOOLS.includes(t)))] : [];
  const { order, pinned } = raw as { order?: unknown; pinned?: unknown };
  if (!Array.isArray(order) || !Array.isArray(pinned)) return fallback;
  const kept = known(order);
  return {
    order: [...kept, ...fallback.order.filter((tool) => !kept.includes(tool))],
    pinned: known(pinned),
  };
}

export function togglePin(layout: NewTabLayout, tool: NewTabTool): NewTabLayout {
  return {
    ...layout,
    pinned: layout.pinned.includes(tool) ? layout.pinned.filter((t) => t !== tool) : [...layout.pinned, tool],
  };
}

/// Moves `tool` one place up or down among `shown`, the tools this context can
/// open, skipping the ones it cannot, so a step always moves it on screen.
export function moveTool(layout: NewTabLayout, tool: NewTabTool, delta: -1 | 1, shown: readonly NewTabTool[]): NewTabLayout {
  const visible = layout.order.filter((t) => shown.includes(t));
  const neighbour = visible[visible.indexOf(tool) + delta];
  if (!neighbour) return layout;
  const order = [...layout.order];
  const a = order.indexOf(tool);
  const b = order.indexOf(neighbour);
  [order[a], order[b]] = [order[b], order[a]];
  return { ...layout, order };
}

/// The cards under Open: pinned tools this context has, in the reader's order.
export function pinnedTools(layout: NewTabLayout, available: readonly NewTabTool[]): NewTabTool[] {
  return layout.order.filter((tool) => layout.pinned.includes(tool) && available.includes(tool));
}

/// The ⋯ menu: every tool this context has, in the reader's order.
export function menuTools(layout: NewTabLayout, available: readonly NewTabTool[]): NewTabTool[] {
  return layout.order.filter((tool) => available.includes(tool));
}

const storageKey = (context: NewTabContext) => `carbon.newTab.${context}`;
const layouts = new Map<NewTabContext, NewTabLayout>();
const listeners = new Set<() => void>();

/// The context's layout, read once from storage and then kept here, so every
/// New tab of that kind draws the same pins.
export function readLayout(context: NewTabContext): NewTabLayout {
  let layout = layouts.get(context);
  if (!layout) {
    layout = coerceLayout(readLocalStorage<unknown>(storageKey(context), null), context);
    layouts.set(context, layout);
  }
  return layout;
}

export function writeLayout(context: NewTabContext, layout: NewTabLayout) {
  layouts.set(context, layout);
  writeLocalStorage(storageKey(context), layout);
  for (const listener of listeners) listener();
}

/// Reset to default: the stored layout is removed rather than overwritten, so
/// a later build's defaults reach a reader who reset.
export function resetLayout(context: NewTabContext) {
  layouts.set(context, defaultLayout(context));
  try {
    localStorage.removeItem(storageKey(context));
  } catch {
    // A store the webview refuses: the default holds for this run.
  }
  for (const listener of listeners) listener();
}

/// Test seam: forgets what was read, as a restart would.
export function forgetLayouts() {
  layouts.clear();
}

export function useNewTabLayout(context: NewTabContext) {
  const layout = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => readLayout(context),
  );
  return {
    layout,
    set: (next: NewTabLayout) => writeLayout(context, next),
    reset: () => resetLayout(context),
  };
}

export type NewTabQuery =
  | { kind: "empty" }
  | { kind: "files"; query: string }
  /// `first` says whether Enter takes the URL row or the best file.
  | { kind: "url"; url: string; query: string; first: boolean };

/// Web endings common enough that a domain using one means a page, not a file.
/// File extensions that are also endings (`.sh`, `.md`, `.rs`, `.py`) are left
/// out on purpose; a file named exactly what was typed still wins (`readQuery`).
const WEB_ENDINGS = new Set([
  "com", "org", "net", "io", "dev", "app", "ai", "co", "so", "gg", "me", "xyz", "info", "edu", "gov", "tech",
  "site", "page", "cloud", "fr", "uk", "de", "eu", "us", "ca", "jp", "nl", "es", "it", "ch", "be", "se", "fm", "tv", "ly",
]);

/// What the search field's text asks for: a file search, a page, or both.
///
/// A scheme, `www.`, or a loopback host is a URL outright. A domain-shaped
/// string — no spaces, dotted labels, an alphabetic ending — is offered as a
/// page beside the file results, first when its ending is a common web one
/// and no file is named exactly that. Anything else searches files alone: the
/// field never turns words into a web search.
export function readQuery(input: string, fileNames: readonly string[] = []): NewTabQuery {
  const query = input.trim();
  if (!query) return { kind: "empty" };
  if (/\s/.test(query)) return { kind: "files", query };
  const scheme = /^(https?|file):\/\//i.test(query);
  const host = (scheme ? query.replace(/^[a-z]+:\/\//i, "") : query).split(/[/?#]/)[0] ?? "";
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?$/i.test(host);
  if (scheme || loopback || /^www\./i.test(query)) return { kind: "url", url: toUrl(query, loopback), query, first: true };
  const domain = /^([a-z0-9-]+\.)+([a-z]{2,63})(:\d+)?$/i.exec(host);
  if (!domain) return { kind: "files", query };
  const named = fileNames.some((name) => name.toLowerCase() === query.toLowerCase());
  const web = WEB_ENDINGS.has(domain[2].toLowerCase());
  return { kind: "url", url: toUrl(query, false), query, first: web && !named };
}

/// The URL in the field where only a page can be opened, as in an Atom, which
/// has no files to search: the same reading as `readQuery`, minus the files.
export function readUrl(input: string): string | null {
  const query = readQuery(input);
  return query.kind === "url" ? query.url : null;
}

function toUrl(query: string, loopback: boolean) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(query)) return query;
  return `${loopback ? "http" : "https"}://${query}`;
}
