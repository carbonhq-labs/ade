import { useCallback, useEffect, useState } from "react";

import { tabOrder, type PanelTab } from "@/components/RightPanel";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { isTerminalView, terminalView, type TerminalTab, type TerminalView } from "@/lib/sessionDock";
import type { NewTabView } from "@/components/layout/ViewTabs";
import type { DocView } from "@/lib/docTabs";

export type AtomTool = "atom" | PanelTab;
export type AtomPaneTab = AtomTool | "terminal";
/// New tabs and Pages fill the view only; neither docks in the side pane.
export type AtomMainTab = "chat" | NewTabView | DocView | AtomTool | TerminalView;

/// One Atom's main and side tabs, keyed by Atom even when its chat resets.
export type AtomDock = {
  /// The chat this pane was built for. A reset gives the Atom a new one, and
  /// what belongs to the old chat — its shells — must not carry over.
  session: string;
  open: boolean;
  active: AtomPaneTab | null;
  /// Tools opened as tabs after the Atom tab, in the order they were opened.
  side: PanelTab[];
  terminals: boolean;
  full: AtomTool[];
  fullTerminals: TerminalTab[];
  main: AtomMainTab;
  subagentId: string | null;
};

export function newAtomDock(session: string, open = true): AtomDock {
  return {
    session, open, active: "atom", side: [], terminals: false,
    full: [], fullTerminals: [], main: "chat", subagentId: null,
  };
}

/// The tools an Atom's pane can hold. An Atom has no repository work of its
/// own, so Changes, PR and Issues are its tasks' alone. Plan stays for a plan
/// card's View plan, with no button of its own.
export const ATOM_TOOLS: readonly PanelTab[] = tabOrder({
  pr: false, docs: true, design: true, issue: false, more: true, plan: true,
}).filter((tab) => tab !== "changes");

/// The titlebar's buttons. No Atom button: the chat's name pill opens that
/// panel.
export const ATOM_TOOL_BUTTONS: readonly AtomPaneTab[] = ["terminal", "browser", "design", "docs", "more"];

export function showAtomTab(dock: AtomDock, tab: AtomPaneTab): AtomDock {
  if (tab === "terminal") return { ...dock, open: true, active: "terminal", terminals: true };
  return {
    ...dock, open: true, active: tab,
    side: tab === "atom" || dock.side.includes(tab) ? dock.side : [...dock.side, tab],
    full: dock.full.filter((t) => t !== tab),
    main: dock.main === tab ? "chat" : dock.main,
  };
}

export function showAtomTool(dock: AtomDock, tab: AtomPaneTab): AtomDock {
  if (tab === "terminal") {
    const shell = dock.fullTerminals.at(-1);
    if (shell && !dock.terminals) return { ...dock, main: terminalView(shell.id) };
  } else if (dock.full.includes(tab)) {
    return { ...dock, main: tab };
  }
  return showAtomTab(dock, tab);
}

/// A link opened from the Atom's chat: its Browser, in the row when expanded
/// there, else in the side pane, beside the reader's chat.
export function showAtomLink(dock: AtomDock): AtomDock {
  return showAtomTool(dock, "browser");
}

function lastSideTab(dock: AtomDock): AtomPaneTab | null {
  return dock.side.at(-1) ?? (dock.terminals ? "terminal" : dock.full.includes("atom") ? null : "atom");
}

export function closeAtomTab(dock: AtomDock, tab: PanelTab): AtomDock {
  const side = dock.side.filter((t) => t !== tab);
  const next: AtomDock = { ...dock, side, full: dock.full.filter((t) => t !== tab), main: dock.main === tab ? "chat" : dock.main };
  return { ...next, active: dock.active === tab ? side[dock.side.indexOf(tab)] ?? lastSideTab(next) : dock.active };
}

/// Moves a tool to the main row. Restoring a closed tab keeps the current view.
export function expandAtomTab(dock: AtomDock, tab: AtomTool, select = true): AtomDock {
  const next = {
    ...dock,
    side: tab === "atom" ? dock.side : dock.side.filter((t) => t !== tab),
    full: dock.full.includes(tab) ? dock.full : [...dock.full, tab],
  };
  return {
    ...next,
    open: dock.active === tab ? false : dock.open,
    active: dock.active === tab ? lastSideTab(next) : dock.active,
    main: select ? tab : dock.main,
  };
}

export function expandAtomTerminal(dock: AtomDock, shell: TerminalTab, terminals: boolean): AtomDock {
  const fullTerminals = dock.fullTerminals.some((tab) => tab.id === shell.id) ? dock.fullTerminals : [...dock.fullTerminals, shell];
  const next = { ...dock, terminals, fullTerminals };
  return {
    ...next,
    open: dock.active === "terminal" ? false : dock.open,
    active: dock.active === "terminal" && !terminals ? lastSideTab(next) : dock.active,
    main: terminalView(shell.id),
  };
}

export function returnAtomTab(dock: AtomDock, tab: AtomTool | TerminalView): AtomDock {
  if (!isTerminalView(tab)) return { ...showAtomTab(dock, tab), main: "chat" };
  return {
    ...showAtomTab(dock, "terminal"),
    fullTerminals: dock.fullTerminals.filter((shell) => terminalView(shell.id) !== tab),
    main: "chat",
  };
}

/// The terminal chord: shows the shells, or hides the pane when they are what
/// it is showing — the session rail's ⌃` on this pane.
export function toggleAtomTerminal(dock: AtomDock): AtomDock {
  if (dock.open && dock.active === "terminal") return { ...dock, open: false };
  if (!dock.terminals && isTerminalView(dock.main)) return { ...dock, main: "chat" };
  return showAtomTool(dock, "terminal");
}

/// Which of the session rail's chords the Atom pane listens for. Each only
/// while its target is on screen, since a listening chord claims its key.
export function atomChordGates({ visible, dock, browserPages, blankTab, docOpen }: {
  /// The Atom page is up with nothing over it.
  visible: boolean;
  dock: AtomDock;
  /// Pages open in the Atom's browser, and whether a blank tab is lit there.
  browserPages: number;
  blankTab: boolean;
  /// A doc is lit in the Docs tab.
  docOpen: boolean;
}) {
  const open = visible && dock.open;
  const sideBrowser = open && dock.active === "browser";
  const browser = visible && (dock.main === "browser" || (dock.main === "chat" && sideBrowser));
  return {
    terminal: visible,
    refresh: visible && (open || dock.main !== "chat"),
    closeBrowserTab: dock.main === "chat" && sideBrowser && (blankTab || browserPages > 0),
    stepBrowser: browser,
    saveDoc: visible && docOpen && (dock.main === "docs" || (open && dock.active === "docs")),
  };
}

export function toggleAtomPane(dock: AtomDock): AtomDock {
  return { ...dock, open: !dock.open };
}

/// The chat header's Atom button: shows the details, or hides the pane when
/// the details are what it is showing.
export function toggleAtomDetails(dock: AtomDock): AtomDock {
  return dock.open && dock.active === "atom" ? { ...dock, open: false } : showAtomTool(dock, "atom");
}

/// Follows the shells the server reports, the way `reconcileTerminals` does for a session.
export function reconcileAtomTerminals(dock: AtomDock, tabs: TerminalTab[]): AtomDock {
  const fullTerminals = dock.fullTerminals.filter((full) => tabs.some((tab) => tab.id === full.id));
  const terminals = tabs.length > fullTerminals.length;
  if (fullTerminals.length === dock.fullTerminals.length && terminals === dock.terminals && (terminals || dock.active !== "terminal")) return dock;
  const next = { ...dock, fullTerminals, terminals };
  return {
    ...next,
    active: dock.active === "terminal" && !terminals ? lastSideTab(next) : dock.active,
    main: isTerminalView(dock.main) && !fullTerminals.some((shell) => terminalView(shell.id) === dock.main) ? "chat" : dock.main,
  };
}

export type AtomDocks = Record<string, AtomDock>;

/// Whether each Atom's pane was last left open, by Atom id. The one part of a
/// pane worth a relaunch: an Atom never seen has no entry, and opens.
export type AtomPaneOpen = Record<string, boolean>;

/// What a pane needs to know about its Atom.
export type AtomRef = { id: string; sessionId: string };

/// The pane carried onto a new chat after a reset: shown or hidden and the
/// tool tabs stay, since they read whichever chat is current, while the old
/// chat's shells are gone.
export function onNewSession(dock: AtomDock, session: string): AtomDock {
  return {
    ...dock, session, terminals: false, fullTerminals: [], subagentId: null,
    active: dock.active === "terminal" ? dock.full.includes("atom") ? dock.side.at(-1) ?? null : "atom" : dock.active,
    main: isTerminalView(dock.main) ? "chat" : dock.main,
  };
}

/// One Atom's pane out of all of them. Never another Atom's: one not seen yet
/// opens on its Atom tab, or as the reader last left that same Atom.
export function atomDockOf(all: AtomDocks, atom: AtomRef, saved: AtomPaneOpen): AtomDock {
  const dock = all[atom.id];
  if (!dock) return newAtomDock(atom.sessionId, saved[atom.id] ?? true);
  return dock.session === atom.sessionId ? dock : onNewSession(dock, atom.sessionId);
}

/// Changes one Atom's pane and leaves every other Atom's as it was.
export function updateAtomDocks(
  all: AtomDocks, atom: AtomRef, update: (dock: AtomDock) => AtomDock, saved: AtomPaneOpen,
): AtomDocks {
  const before = atomDockOf(all, atom, saved);
  const after = update(before);
  return after === before && all[atom.id] === before ? all : { ...all, [atom.id]: after };
}

/// `saved` with every pane's current open state written in. The same object
/// when nothing moved, so the write to storage is skipped.
export function rememberOpen(saved: AtomPaneOpen, all: AtomDocks): AtomPaneOpen {
  let next = saved;
  for (const [id, dock] of Object.entries(all)) {
    if (next[id] === dock.open) continue;
    if (next === saved) next = { ...saved };
    next[id] = dock.open;
  }
  return next;
}

/// Each Atom's pane. Tabs live in memory like a session's dock; whether the
/// pane is shown is kept per Atom across relaunches.
export function useAtomDocks() {
  const [saved, setSaved] = useLocalStorage<AtomPaneOpen>("carbon.atoms.paneOpen", {});
  const [docks, setDocks] = useState<AtomDocks>({});
  useEffect(() => {
    setSaved((prev) => rememberOpen(prev, docks));
  }, [docks, setSaved]);
  const dockFor = useCallback((atom: AtomRef) => atomDockOf(docks, atom, saved), [docks, saved]);
  const change = useCallback((atom: AtomRef, update: (dock: AtomDock) => AtomDock) => {
    setDocks((all) => updateAtomDocks(all, atom, update, saved));
  }, [saved]);
  return { dockFor, change };
}
