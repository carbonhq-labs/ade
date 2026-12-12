/// The Atoms page's tabs, as a browser's: each tab is a trail of what the page
/// showed — the Board on a view or channel, an Atom's chat, a task — with its
/// own Back and Forward. Picking an Atom, a Board view or a task moves the lit
/// tab; only + / ⌘T and ⌘-click or middle-click open another. With nothing
/// picked the page is on the Board's Inbox; it never picks an Atom by itself.
///
/// Only the Atoms page works this way. Elsewhere the app keeps one history
/// (navHistory.ts), where the whole Atoms page is a single place.
///
/// A module store: the titlebar strip and the page body both read it.
/// Persisted whole, histories included, so a restart keeps every tab's Back.
import { useSyncExternalStore } from "react";

import { channel } from "@/lib/channel";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import type { BoardRoute } from "@/components/board/BoardSidebar";

export type AtomsView =
  | { kind: "board"; route: BoardRoute }
  | { kind: "atom"; atomId: string }
  /// `atomId` is the Atom that started the task, where known.
  | { kind: "task"; sessionId: string; atomId?: string }
  /// The unified New tab (#327), opened by + and ⌘T. `atomId` is the Atom on
  /// screen when it opened, which its tool cards act on; without one only a
  /// page can be opened.
  | { kind: "new"; atomId?: string };

export const ATOMS_INBOX: AtomsView = { kind: "board", route: { kind: "inbox" } };

export type ViewHistory = { stack: AtomsView[]; index: number };
export type AtomsTab = { id: string; history: ViewHistory };
export type AtomsTabsState = { tabs: AtomsTab[]; active: string };

/// A new key: `carbon.atoms.tabs` held the old strip, read once to migrate and
/// left as it was, so an older build still finds its own.
const KEY = "carbon.atoms.places";
const LEGACY_KEY = "carbon.atoms.tabs";
/// How far back one tab's trail reaches.
const DEPTH = 50;

export function viewKey(view: AtomsView): string {
  if (view.kind === "atom") return `atom:${view.atomId}`;
  if (view.kind === "task") return `task:${view.sessionId}`;
  if (view.kind === "new") return `new:${view.atomId ?? ""}`;
  const at = view.route.kind === "channel" ? `board:channel:${view.route.path}` : `board:${view.route.kind}`;
  return view.route.thread ? `${at}#${view.route.thread}` : at;
}

let serial = 0;
/// Unique within a run and across restarts: a saved id is never minted again.
export const mintTabId = () => `atoms-${Date.now().toString(36)}-${(serial++).toString(36)}`;

const tabAt = (view: AtomsView, id = mintTabId()): AtomsTab => ({ id, history: { stack: [view], index: 0 } });

export function viewOf(tab: AtomsTab): AtomsView {
  return tab.history.stack[tab.history.index] ?? ATOMS_INBOX;
}

export function activeTab(state: AtomsTabsState): AtomsTab {
  return state.tabs.find((t) => t.id === state.active) ?? state.tabs[0];
}

export function activeView(state: AtomsTabsState): AtomsView {
  return viewOf(activeTab(state));
}

export const initialTabs = (view: AtomsView = ATOMS_INBOX): AtomsTabsState => {
  const tab = tabAt(view);
  return { tabs: [tab], active: tab.id };
};

function replaceTab(state: AtomsTabsState, tab: AtomsTab): AtomsTabsState {
  return { ...state, tabs: state.tabs.map((t) => (t.id === tab.id ? tab : t)) };
}

/// The lit tab, or `tabId`, arrives at `view`, dropping whatever was ahead
/// of it. A tab closed meanwhile goes nowhere.
export function navigate(state: AtomsTabsState, view: AtomsView, tabId = state.active): AtomsTabsState {
  const tab = tabId === state.active ? activeTab(state) : state.tabs.find((t) => t.id === tabId);
  if (!tab) return state;
  const { stack, index } = tab.history;
  if (viewKey(stack[index]) === viewKey(view)) return settle(state, view, tab.id);
  const next = [...stack.slice(0, index + 1), view].slice(-DEPTH);
  return replaceTab(state, { ...tab, history: { stack: next, index: next.length - 1 } });
}

/// The lit tab's view rewritten with no history entry: the same place said
/// more fully, as a task whose Atom became known.
export function settle(state: AtomsTabsState, view: AtomsView, tabId = state.active): AtomsTabsState {
  const tab = tabId === state.active ? activeTab(state) : state.tabs.find((t) => t.id === tabId);
  if (!tab || JSON.stringify(viewOf(tab)) === JSON.stringify(view)) return state;
  const stack = [...tab.history.stack];
  stack[tab.history.index] = view;
  return replaceTab(state, { ...tab, history: { ...tab.history, stack } });
}

/// A new tab right of the lit one, or of `beside`, as a browser's link
/// opened in a tab lands. `background` (⌘-click, middle-click) leaves the
/// reader where they are.
export function openTab(state: AtomsTabsState, view: AtomsView, background = false, id?: string, beside = state.active): AtomsTabsState {
  const tab = tabAt(view, id);
  const at = state.tabs.findIndex((t) => t.id === beside);
  const tabs = [...state.tabs];
  tabs.splice(at === -1 ? tabs.length : at + 1, 0, tab);
  return { tabs, active: background ? state.active : tab.id };
}

export function activate(state: AtomsTabsState, id: string): AtomsTabsState {
  return state.active !== id && state.tabs.some((t) => t.id === id) ? { ...state, active: id } : state;
}

/// Closing the lit tab moves to its right-hand neighbour, else its left. The
/// last tab never closes: the page always has something to show.
export function closeTab(state: AtomsTabsState, id: string): AtomsTabsState {
  const at = state.tabs.findIndex((t) => t.id === id);
  if (at === -1 || state.tabs.length === 1) return state;
  const tabs = state.tabs.filter((t) => t.id !== id);
  if (state.active !== id) return { ...state, tabs };
  return { tabs, active: (tabs[at] ?? tabs[at - 1]).id };
}

export function moveTab(state: AtomsTabsState, id: string, to: number): AtomsTabsState {
  const from = state.tabs.findIndex((t) => t.id === id);
  if (from === -1) return state;
  const tabs = [...state.tabs];
  const [tab] = tabs.splice(from, 1);
  tabs.splice(Math.max(0, Math.min(to, tabs.length)), 0, tab);
  return tabs.every((t, i) => t === state.tabs[i]) ? state : { ...state, tabs };
}

/// The lit tab's Back (`-1`) or Forward (`1`), stepping over views that can
/// no longer be shown (a deleted Atom, a settled task). Null where there is
/// nowhere to go, which is where the app's own history takes over.
export function stepTab(
  state: AtomsTabsState,
  delta: -1 | 1,
  usable: (view: AtomsView) => boolean,
): { state: AtomsTabsState; view: AtomsView } | null {
  const tab = activeTab(state);
  const { stack, index } = tab.history;
  const here = viewKey(stack[index]);
  for (let i = index + delta; i >= 0 && i < stack.length; i += delta) {
    const view = stack[i];
    if (viewKey(view) === here || !usable(view)) continue;
    return { state: replaceTab(state, { ...tab, history: { stack, index: i } }), view };
  }
  return null;
}

/// A tab showing this task already, so ⌘-click lights nothing twice: two
/// composers on one draft would each send it.
export function tabShowing(state: AtomsTabsState, view: AtomsView): AtomsTab | null {
  const key = viewKey(view);
  return state.tabs.find((t) => viewKey(viewOf(t)) === key) ?? null;
}

/// A New tab (`tabId`) moving on to its Atom's chat. An Atom's tools are the
/// Atom's, not a tab's, so where another tab already shows that chat the New
/// tab closes into it, as a browser's "switch to tab" does; otherwise it
/// moves on in place, keeping Back. A New tab no longer lit closes without
/// lighting anything.
export function newTabToAtom(state: AtomsTabsState, atomId: string, tabId = state.active): AtomsTabsState {
  const view: AtomsView = { kind: "atom", atomId };
  const open = state.tabs.find((t) => t.id !== tabId && viewKey(viewOf(t)) === viewKey(view));
  if (!open || !state.tabs.some((t) => t.id === tabId)) return navigate(state, view, tabId);
  const tabs = state.tabs.filter((t) => t.id !== tabId);
  return { tabs, active: state.active === tabId ? open.id : state.active };
}

/// A click on the Atoms page, read while it is handled: whether it asked for a
/// new tab, which tab it was made in and what that tab showed (`viewKey`).
/// Taken before anything async, so a link resolved later still lands where it
/// was clicked.
export type AtomsClick = { newTab: boolean; tab: string; at: string };

/// Where a link clicked on the Atoms page goes: a view a tab can show, or a
/// page the Atoms page has to give way to — a session off the active list, or
/// Automations for a run with no session.
export type AtomsDestination =
  | { kind: "view"; view: AtomsView }
  | { kind: "away"; to: "automations" }
  | { kind: "away"; to: "session"; sessionId: string };

/// The destination of a session link, or of a run by its session. `atomChat`
/// names the Atom whose own chat a session is, `active` says a task can have
/// a tab, and `atomOf` names the Atom a task goes with.
export function sessionDestination(sessionId: string | undefined, look: {
  atomChat: (sessionId: string) => string | undefined;
  active: (sessionId: string) => boolean;
  atomOf: (sessionId: string) => string | undefined;
}): AtomsDestination {
  if (!sessionId) return { kind: "away", to: "automations" };
  const chat = look.atomChat(sessionId);
  if (chat) return { kind: "view", view: { kind: "atom", atomId: chat } };
  if (!look.active(sessionId)) return { kind: "away", to: "session", sessionId };
  const atomId = look.atomOf(sessionId);
  return { kind: "view", view: { kind: "task", sessionId, ...(atomId ? { atomId } : {}) } };
}

/// What following a link does once its destination is known.
export type AtomsLanding =
  | { kind: "tabs"; state: AtomsTabsState }
  | Extract<AtomsDestination, { kind: "away" }>
  /// ⌘- or middle-clicked, but no background tab can show it.
  | { kind: "refused" }
  /// It would leave the page, but the reader is no longer where they clicked.
  | { kind: "stale" };

/// A view goes through `follow`, which never touches the page on screen. A
/// page elsewhere replaces the whole screen, so it is taken only on a plain
/// click whose tab is still lit, still on the view it was clicked from, with
/// the Atoms page still up (`shown`: open, and Settings not over it).
export function land(state: AtomsTabsState, to: AtomsDestination, click: AtomsClick, shown: boolean): AtomsLanding {
  if (to.kind === "view") return { kind: "tabs", state: follow(state, to.view, click) };
  if (click.newTab) return { kind: "refused" };
  const still = shown && state.active === click.tab && viewKey(activeView(state)) === click.at;
  return still ? to : { kind: "stale" };
}

/// Follows a link clicked as `click` says: its own tab in the background, or
/// the tab it was clicked in, lit or not by now. A task has one tab at most —
/// two composers on one draft would each send it.
export function follow(state: AtomsTabsState, view: AtomsView, click: AtomsClick): AtomsTabsState {
  if (!click.newTab) return navigate(state, view, click.tab);
  if (view.kind === "task" && tabShowing(state, view)) return state;
  return openTab(state, view, true, undefined, click.tab);
}

/// Where a tab dragged to index `to` of `[...before, lit, ...after]` (the
/// order `RowSiblings.move` speaks) lands, as that whole order. The lit tab's
/// own views count as one place, since a tab never lands among them.
export function reorderRow(before: readonly string[], lit: string, after: readonly string[], key: string, to: number): string[] {
  const rest = [...before, lit, ...after].filter((k) => k !== key);
  rest.splice(Math.max(0, Math.min(to, rest.length)), 0, key);
  return rest;
}

/// Reads a saved view, or null where this build cannot draw it.
export function coerceView(raw: unknown): AtomsView | null {
  if (!raw || typeof raw !== "object") return null;
  const v = raw as Record<string, unknown>;
  const str = (x: unknown) => (typeof x === "string" && x ? x : null);
  if (v.kind === "atom" && str(v.atomId)) return { kind: "atom", atomId: v.atomId as string };
  if (v.kind === "task" && str(v.sessionId)) {
    return { kind: "task", sessionId: v.sessionId as string, ...(str(v.atomId) ? { atomId: v.atomId as string } : {}) };
  }
  if (v.kind === "new") return { kind: "new", ...(str(v.atomId) ? { atomId: v.atomId as string } : {}) };
  if (v.kind === "board") {
    const r = v.route as Record<string, unknown> | undefined;
    const thread = r?.kind !== "tasks" && str(r?.thread) ? { thread: r!.thread as string } : {};
    if (r?.kind === "channel" && str(r.path)) return { kind: "board", route: { kind: "channel", path: r.path as string, ...thread } };
    if (r && (r.kind === "inbox" || r.kind === "threads" || r.kind === "mentions" || r.kind === "tasks")) {
      return { kind: "board", route: { kind: r.kind, ...thread } };
    }
  }
  return null;
}

function coerceHistory(raw: unknown): ViewHistory | null {
  if (!raw || typeof raw !== "object") return null;
  const { stack, index } = raw as { stack?: unknown; index?: unknown };
  if (!Array.isArray(stack)) return null;
  // A bad entry costs that entry; the index follows the entries kept before it.
  const kept: AtomsView[] = [];
  let at = 0;
  stack.forEach((entry, i) => {
    const view = coerceView(entry);
    if (!view) return;
    if (typeof index === "number" && i <= index) at = kept.length;
    kept.push(view);
  });
  const drop = Math.max(0, kept.length - DEPTH);
  return kept.length ? { stack: kept.slice(drop), index: Math.max(0, at - drop) } : null;
}

/// The old strip (one Atom tab and task tabs) as tabs of their own, in the
/// strip's order and lit as it was.
export function migrateAtomTabs(raw: unknown): AtomsTabsState | null {
  if (!raw || typeof raw !== "object") return null;
  const { tabs, active } = raw as { tabs?: unknown; active?: unknown };
  if (!Array.isArray(tabs)) return null;
  const out: AtomsTab[] = [];
  let lit: string | null = null;
  for (const t of tabs) {
    if (!t || typeof t !== "object") continue;
    const view = coerceView(t.kind === "atom" ? { kind: "atom", atomId: t.atomId }
      : { kind: "task", sessionId: t.sessionId, atomId: t.atomId });
    if (!view || out.some((o) => viewKey(viewOf(o)) === viewKey(view))) continue;
    const tab = tabAt(view);
    out.push(tab);
    if (typeof t.id === "string" && t.id === active) lit = tab.id;
  }
  return out.length ? { tabs: out, active: lit ?? out[0].id } : null;
}

/// Reads whatever a previous build wrote. A bad tab costs that tab, never the
/// row; with nothing usable the old strip is migrated, and with none of that
/// either the page starts on one tab on the Inbox.
export function coerceAtomsTabs(raw: unknown, legacy: unknown = null): AtomsTabsState {
  if (raw && typeof raw === "object" && Array.isArray((raw as { tabs?: unknown }).tabs)) {
    const { tabs, active } = raw as { tabs: unknown[]; active?: unknown };
    const kept: AtomsTab[] = [];
    for (const t of tabs) {
      if (!t || typeof t !== "object") continue;
      const { id, history } = t as { id?: unknown; history?: unknown };
      const h = coerceHistory(history);
      if (typeof id !== "string" || !id || !h || kept.some((k) => k.id === id)) continue;
      kept.push({ id, history: h });
    }
    if (kept.length) return { tabs: kept, active: kept.some((t) => t.id === active) ? (active as string) : kept[0].id };
  }
  return migrateAtomTabs(legacy) ?? initialTabs();
}

const changed = channel<void>();
let current: AtomsTabsState | null = null;

export function readAtomsTabs(): AtomsTabsState {
  current ??= coerceAtomsTabs(readLocalStorage<unknown>(KEY, null), readLocalStorage<unknown>(LEGACY_KEY, null));
  return current;
}

/// A New tab's Page or Slides. Creating one is a round trip, so `click` is
/// taken before it: the document is always made, in whatever row `create`
/// names, and `show` runs only if the tab that asked still shows that New
/// tab — told whether it is the lit one — so a tab lit or closed meanwhile
/// never has the document forced on it.
export async function newTabDocument<T>(click: AtomsClick, create: () => Promise<T>, show: (doc: T, lit: boolean) => void): Promise<T> {
  const doc = await create();
  const now = readAtomsTabs();
  const from = now.tabs.find((t) => t.id === click.tab);
  if (from && viewKey(viewOf(from)) === click.at) show(doc, now.active === click.tab);
  return doc;
}

/// Applies one of the rules above to the stored row, and answers the result.
export function editAtomsTabs(edit: (state: AtomsTabsState) => AtomsTabsState): AtomsTabsState {
  const before = readAtomsTabs();
  const next = edit(before);
  if (next === before) return before;
  current = next;
  writeLocalStorage(KEY, next);
  changed.emit();
  return next;
}

export function useAtomsTabs(): AtomsTabsState {
  return useSyncExternalStore(changed.subscribe, readAtomsTabs);
}

/// Test seam: forgets what was read, as a restart would.
export function forgetAtomsTabs() {
  current = null;
}

/// Where the Tasks page stood when a task tab took the session column, so
/// leaving the Atoms page puts it back. The column reads one selection, so a
/// task tab has to borrow it; the Tasks page never sees that it was lent.
export type TasksSelection = { session: string | null; draft: string | null };
export type SelectionLoan = { from: TasksSelection; task: string } | null;

/// A task tab taking the column. The first loan remembers the Tasks page's
/// selection; later ones only move which task holds it, since by then the
/// selection is the page's own and not the reader's.
export function lendSelection(loan: SelectionLoan, task: string, current: TasksSelection): SelectionLoan {
  if (loan) return loan.task === task ? loan : { ...loan, task };
  return { from: current, task };
}

/// Whether the Tasks selection goes back, once no task tab holds the column
/// (`held` false: an Atom's chat lit, or the page left). It goes back where the
/// selection is still the lent task, or where the lent task is gone (`taskGone`:
/// deleted or settled) and its removal left nothing selected, since deleting
/// the selected session falls back to a new task on its own. Anything else
/// means the way out chose for itself — a notice, a link, ⌘N — and that wins.
export function settleLoan(loan: SelectionLoan, held: boolean, selected: string | null, taskGone = false): {
  loan: SelectionLoan;
  restore: TasksSelection | null;
} {
  if (!loan || held) return { loan, restore: null };
  const lent = selected === loan.task || (taskGone && selected === null);
  return { loan: null, restore: lent ? loan.from : null };
}

/// Whether a step back to the Tasks page lands where the loan came from. It
/// then leaves the selection to the give-back, since history records only the
/// session: a lent draft reads as no session, and selecting that opened an
/// empty new task over the draft.
export function returnsToLoan(loan: SelectionLoan, selected: string | null, sessionId: string | null): boolean {
  return !!loan && loan.task === selected && loan.from.session === sessionId;
}

/// What giving the selection back does. A draft comes back with its own
/// controls, read before it reopens: reopened first, it would take the
/// preferences a new task starts from and save them over the draft's picks.
/// A draft deleted while lent falls back to a plain new task.
export type GiveBack<D> = { kind: "session"; sessionId: string } | { kind: "draft"; draft: D } | { kind: "new" };
export function giveBack<D>(from: TasksSelection, getDraft: (id: string) => D | undefined): GiveBack<D> {
  if (from.session) return { kind: "session", sessionId: from.session };
  const draft = from.draft ? getDraft(from.draft) : undefined;
  return draft ? { kind: "draft", draft } : { kind: "new" };
}

/// Whether the session's own row (Chat, Diff, Files, pages) is the titlebar's:
/// on the Tasks page, and on an Atom's task. On an Atom's chat or the Board
/// their own row takes its place.
export function sessionTabsPlace(atomsOpen: boolean, view: AtomsView): "titlebar" | "none" {
  return !atomsOpen || view.kind === "task" ? "titlebar" : "none";
}
