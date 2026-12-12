import { useSyncExternalStore } from "react";

import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import type { ServerId } from "@/lib/transport";

/// A Page or a slide deck open as a tab in a session's or an Atom's own row.
/// The document stays in Spaces; the row only remembers which one it shows.
export type DocTab = { id: string; server: ServerId; title: string; deck: boolean };

/// The view a doc tab lights: `doc:<server>:<id>`, unique per document, so a
/// row never holds one document twice.
export type DocView = `doc:${string}`;

export const docView = (doc: Pick<DocTab, "id" | "server">): DocView => `doc:${doc.server}:${doc.id}`;
export const isDocView = (tab: string | null | undefined): tab is DocView => !!tab?.startsWith("doc:");

/// Rows by session id, kept across restarts like the rest of the row's tabs.
const KEY = "carbon.docTabs";
let rows: Record<string, DocTab[]> | null = null;
const listeners = new Set<() => void>();
const flushes = new Map<string, () => void>();

function all(): Record<string, DocTab[]> {
  rows ??= coerce(readLocalStorage<unknown>(KEY, {}));
  return rows;
}

function coerce(raw: unknown): Record<string, DocTab[]> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, DocTab[]> = {};
  for (const [row, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    const kept = list.filter((d): d is DocTab =>
      !!d && typeof d.id === "string" && typeof d.server === "string" && typeof d.title === "string");
    if (kept.length) out[row] = kept.map((d) => ({ ...d, deck: d.deck === true }));
  }
  return out;
}

function write(next: Record<string, DocTab[]>) {
  rows = next;
  writeLocalStorage(KEY, next);
  for (const listener of listeners) listener();
}

const EMPTY: DocTab[] = [];

export function docTabs(row: string): DocTab[] {
  return all()[row] ?? EMPTY;
}

/// Adds the document to the row, or leaves the tab already showing it.
export function openDocTab(row: string, doc: DocTab) {
  const list = docTabs(row);
  if (list.some((d) => docView(d) === docView(doc))) return;
  write({ ...all(), [row]: [...list, doc] });
}

/// Saves the open editor's pending edit before the tab goes.
export function closeDocTab(row: string, view: DocView) {
  flushes.get(`${row}\n${view}`)?.();
  flushes.delete(`${row}\n${view}`);
  const list = docTabs(row).filter((d) => docView(d) !== view);
  const { [row]: _gone, ...rest } = all();
  write(list.length ? { ...rest, [row]: list } : rest);
}

/// The label follows the document's title as it is edited.
export function retitleDocTab(row: string, view: DocView, title: string) {
  const list = docTabs(row);
  if (!list.some((d) => docView(d) === view && d.title !== title)) return;
  write({ ...all(), [row]: list.map((d) => (docView(d) === view ? { ...d, title } : d)) });
}

/// The editor hands over its flush, so closing or leaving the tab saves first.
export function setDocFlush(row: string, view: DocView, flush: (() => void) | null) {
  if (flush) flushes.set(`${row}\n${view}`, flush);
  else flushes.delete(`${row}\n${view}`);
}

export function flushDoc(row: string, view: DocView) {
  flushes.get(`${row}\n${view}`)?.();
}

/// Test seam: forgets what was read, as a restart would.
export function forgetDocTabs() {
  rows = null;
  flushes.clear();
}

export function useDocTabs(row: string): DocTab[] {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => docTabs(row),
  );
}
