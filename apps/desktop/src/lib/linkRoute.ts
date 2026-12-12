import type { AtomRef } from "@/components/atoms/atomDock";
import { safeLinkUrl } from "@/lib/linkMark";

export type LinkRoute =
  | { to: "system" }
  | { to: "atom"; atom: AtomRef }
  | { to: "session"; sessionId: string };

/// Where a transcript link opens. The Atom on screen takes it into its own
/// Browser and the reader stays on the Atom; selecting its session instead
/// left the Atoms page for the Home page (#323). A task tab shows no Atom, so
/// its links go to the task's Browser as in the Tasks view.
export function linkRoute(atom: AtomRef | null, selected: string | null): LinkRoute {
  if (atom) return { to: "atom", atom };
  if (selected) return { to: "session", sessionId: selected };
  return { to: "system" };
}

/// The browser row every Board tab shares: its Browser, Design and Docs.
export const BOARD_TOOL_ROW = "board-workspace";

export type BoardLinkRoute =
  | { to: "none" }
  | { to: "board"; url: string; background: boolean };

/// Where a web link clicked on the Board opens: always the Board's own
/// Browser, never the system browser. A plain click lights the tab and shows
/// the Browser; ⌘-click or middle-click (`newTab`) leaves it unlit behind the
/// Board, the way #356 opens every other Atoms page link in a background tab.
/// Anything but `http(s)` opens nowhere.
export function boardLinkRoute(target: string, newTab: boolean): BoardLinkRoute {
  const url = safeLinkUrl(target);
  if (!url) return { to: "none" };
  return { to: "board", url: url.href, background: newTab };
}
