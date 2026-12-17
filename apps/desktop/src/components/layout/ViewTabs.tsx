import { PANEL_LABELS, PANEL_TABS, type PanelTab } from "@/components/RightPanel";
import { SessionToolIcon } from "@/components/layout/SessionToolTab";
import {
  ChatBubbleOvalLeftIcon,

} from "@heroicons/react/16/solid";
import { terminalView, terminalLabel, type TerminalTab, type TerminalView } from "@/lib/sessionDock";
import { TerminalOutline18 } from "@/components/icons/nucleo/TerminalOutline18";
import { Folder, X } from "lucide-react";
import { PlusOutline18 } from "@/components/icons/nucleo/PlusOutline18";
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";

import AgentBeam from "@/components/browser/AgentBeam";
import Favicon, { hostOf } from "@/components/browser/Favicon";
import { TabActivityBeam, TabActivityOrb } from "@/components/layout/TabActivity";
import TabStrip, { useInStrip } from "@/components/layout/TabStrip";
import FileIcon from "@/components/FileIcon";
import GlobeFilledIcon from "@/components/icons/GlobeFilledIcon";
import Orb from "@/components/Orb";
import ShortcutKeys from "@/components/ShortcutKeys";
import TabMenu from "@/components/browser/TabMenu";
import { ContextMenuTrigger } from "@/components/ui/context-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useDragReorder } from "@/hooks/useDragReorder";
import { useDigitHotkey, useHotkey } from "@/hooks/useHotkey";
import { activateFile, closeFile, reopenFile, useOpenFiles } from "@/hooks/useOpenFiles";
import {
  activateBlankTab,
  activateTab,
  addBlankTab,
  closeBlankTab,
  closeTab,
  openInBrowser,
  setPendingTab,
  useBlankTabs,
  useBrowserTabs,
  useParkedTabs,
  usePendingTab,
} from "@/lib/browser";
import { useCanvasActivity } from "@/lib/canvasActivity";
import { closeDocTab, docView, flushDoc, isDocView, useDocTabs, type DocView } from "@/lib/docTabs";
import { PageOutline18 } from "@/components/icons/nucleo/PageOutline18";
import { SlideshowOutline18 } from "@/components/icons/nucleo/SlideshowOutline18";
import type { CanvasFile } from "@/lib/canvasFile";
import { tabLabels } from "@/lib/fileTree";
import {
  conversationAt,
  markClosedSlot,
  moveKey,
  popClosedTab,
  pushClosedTab,
  reconcile,
  type TabKey,
} from "@/lib/tabOrder";
import { cn } from "@/lib/utils";

/// Which view fills the main column.
export const VIEW_TABS = ["chat", "files", ...PANEL_TABS] as const;

/// One New tab of the row's; + and ⌘T each open another, as a browser's do.
export type NewTabView = `newtab:${string}`;
export const isNewTabView = (tab: string | null | undefined): tab is NewTabView => !!tab?.startsWith("newtab:");

export type ViewTab = (typeof VIEW_TABS)[number] | TerminalView | NewTabView | DocView;

/// The pointer crosses this row on its way to everything below it, so a
/// tooltip waits for a hover that means it — the crew's own delay.
const TIP_DELAY = 700;

/// Where a fresh session's row starts.
const DEFAULT_ORDER: TabKey[] = ["chat", "changes", "files"];

/// Each session's row as the reader arranged it. In memory, like the view tab
/// itself: a restart puts every row back to the default.
// ponytail: module map written during render, idempotent; a store if anything else needs to read it.
const orders = new Map<string, TabKey[]>();

// ponytail: one row is ever mounted (the shown session's), so one slot.
let closeActive: (() => boolean) | null = null;

/// Closes the row's lit tab the way its cross does — moving to whatever sat
/// beside it in the row — for ⌘W, whose binding lives in `App`. False where
/// the lit tab cannot be closed, so the caller can fall through.
export function closeActiveTab(): boolean {
  return closeActive?.() ?? false;
}

const fileTabs = new Set<string>();

/// Each row's New tabs, in the order they were opened.
const newTabs = new Map<string, NewTabView[]>();
let newTabSerial = 0;
/// A New tab that turned into something not on screen yet: the view still
/// reads it until a terminal or a page arrives, and must not draw it back.
const settling = new Map<string, NewTabView>();
/// Where a New tab stood when it turned into something else, so whatever it
/// became takes its slot even when that arrives a render or a round trip later
/// (a terminal, a page).
const heirSlots = new Map<string, { at: number; until: number }>();
const rowListeners = new Set<() => void>();

/// The New tab `view` is turning into a tool, a page or a file: it leaves the
/// row, and the next tab to arrive takes its place — or `heir`, a tab already
/// in the row, as a Page created before the New tab let go is.
export function settleNewTab(sessionId: string, view: string | null, heir?: TabKey) {
  const list = newTabs.get(sessionId) ?? [];
  if (!isNewTabView(view) || !list.includes(view)) return;
  newTabs.set(sessionId, list.filter((v) => v !== view));
  settling.set(sessionId, view);
  const order = orders.get(sessionId) ?? [];
  const at = order.indexOf(view);
  if (at !== -1 && heir && order.includes(heir)) {
    orders.set(sessionId, order.filter((key) => key !== heir).map((key) => (key === view ? heir : key)));
  } else if (at !== -1) heirSlots.set(sessionId, { at, until: Date.now() + 3000 });
  for (const listener of rowListeners) listener();
}

/// A New tab view minted into `sessionId`'s row from outside it: the Atoms
/// page's + opens a tab whose Board row starts on one.
export function mintNewTab(sessionId: string): NewTabView {
  const view: NewTabView = `newtab:${++newTabSerial}`;
  newTabs.set(sessionId, [...(newTabs.get(sessionId) ?? []), view]);
  for (const listener of rowListeners) listener();
  return view;
}

/// Takes a New tab view out of its row with nothing taking its place.
export function dropNewTab(sessionId: string, view: NewTabView) {
  newTabs.set(sessionId, (newTabs.get(sessionId) ?? []).filter((v) => v !== view));
  for (const listener of rowListeners) listener();
}

/// Solid marks, the way a page's favicon is a filled mark rather than a line
/// drawing, in the muted grey every icon here takes.
const MARK = "size-4 shrink-0 text-muted-foreground";
// The project picker's own folder, so a folder means one thing.
const FOLDER = <Folder className="size-3.5 shrink-0 fill-current text-muted-foreground" />;

type Item = {
  key: TabKey;
  icon: React.ReactNode;
  label: string;
  active: boolean;
  pick: () => void;
  close?: () => void;
  duplicate?: () => void;
  /// Sized by its own label rather than by the row.
  fixed?: boolean;
  rename?: Rename;
  overlay?: React.ReactNode;
  /// Another conversation's tab sharing the row (`SiblingTab`).
  sibling?: boolean;
};

/// A tab of another conversation in this row: the Atoms page's Atom and task
/// tabs around the one on screen. Numbered and stepped with the row's own tabs;
/// dragging one moves it among the conversations, never among this one's views.
export type SiblingTab = Pick<Item, "icon" | "label" | "pick" | "close"> & { key: string; active?: boolean };

/// The conversations sharing the row: those drawn before this one's tabs and
/// those after, and where a dragged one lands, as an index into
/// `[...before, this, ...after]`.
export type RowSiblings = {
  before: SiblingTab[];
  after: SiblingTab[];
  move: (key: string, to: number) => void;
  moveLead?: (to: number) => void;
};

/// The titlebar as a browser's tab strip.
///
/// One row the reader arranges however they like: the session's chat, its
/// diff, the browser's pages and the open files are all tabs of it, and any of
/// them can be dragged anywhere. Files with nothing open keeps a stand-in tab
/// so it can still be reached; the browser has none. ⌘1–⌘9 go by position, and +
/// at the end, or ⌘T, opens the New tab, whose body the row's owner draws.
///
/// **It never scrolls.** Tabs shrink together — the active one holds its full
/// width, the rest give way to 100px and past that to an icon — so every tab
/// stays one click away.
export default function ViewTabs({
  active = true,
  sessionId,
  title,
  tab,
  onChange,
  alignX = 0,
  rename,
  working = false,
  repoTabs = true,
  filesEnabled = repoTabs,
  extraTab,
  label,
  designCanvas,
  bare = false,
  stepChords = true,
  siblings,
  chatIcon,
  hideChat = false,
  closeChat,
  onNewTab,
  fullTools, availableTools, openTool, restoreTool, closeTool, fullTerminals, closeTerminal,
}: {
  active?: boolean;
  /// Mid-turn: off Chat, the chat tab's icon says so, since the transcript
  /// that would is not on screen.
  working?: boolean;
  sessionId: string;
  /// Diff and Files become available once the task has a working directory.
  repoTabs?: boolean;
  filesEnabled?: boolean;
  extraTab?: Pick<Item, "key" | "icon" | "label" | "active" | "pick" | "close">;
  label?: string;
  designCanvas?: CanvasFile;
  /// Drawn as a row of pills inside the sheet rather than in the titlebar.
  bare?: boolean;
  /// ⌘1–⌘9 and ⌘⇧[ ⌘⇧] step this row. Off under the Atoms page's conversation
  /// strip, which keeps them so the chords move between conversations the same
  /// way from an Atom's chat and from a task.
  stepChords?: boolean;
  /// Other conversations drawn in this same row, as on the Atoms page.
  siblings?: RowSiblings;
  /// The chat tab's own mark and close, where it stands for a conversation
  /// rather than for this session's chat view: an Atom, or a task on its page.
  chatIcon?: React.ReactNode;
  hideChat?: boolean;
  closeChat?: () => void;
  /// + and ⌘T, given by a row whose new tabs are not its own (the Atoms page's).
  onNewTab?: () => void;
  fullTools: PanelTab[];
  fullTerminals: TerminalTab[];
  closeTerminal: (id: string) => void;
  availableTools: readonly PanelTab[];
  openTool: (tab: PanelTab) => void;
  restoreTool: (tab: PanelTab) => void;
  closeTool: (tab: PanelTab) => void;
  /// The session's own title and how to change it; absent where the chat
  /// stands for a group rather than one session.
  rename?: Rename;
  /// Where the sheet starts, from the header's left. The row lines up with it.
  alignX?: number;
  /// The chat's tab, which stands for the session: `project / title`.
  title: string;
  tab: ViewTab | null;
  onChange: (tab: ViewTab) => void;
}) {
  const loadedPages = useBrowserTabs(sessionId);
  const designWorking = useCanvasActivity(designCanvas);
  const fullBrowser = fullTools.includes("browser");
  const showPages = !repoTabs || fullBrowser || tab === "browser";
  const pages = showPages ? loadedPages ?? [] : [];
  const pending = usePendingTab(sessionId);
  const blanks = useBlankTabs(sessionId);
  useLayoutEffect(() => {
    if (fullBrowser && loadedPages?.length === 0 && blanks.ids.length === 0) closeTool("browser");
  }, [fullBrowser, loadedPages, blanks.ids.length, closeTool]);
  const parkedPages = useParkedTabs(sessionId);
  const { open: openFiles, active: activeFile } = useOpenFiles(sessionId);
  const files = filesEnabled ? openFiles : [];
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    rowListeners.add(bump);
    return () => void rowListeners.delete(bump);
  }, []);
  const fileLabels = tabLabels(files.map((f) => f.path));

  // The view on screen always has its tab, however it was reached — the Diff
  // button in the panel, a file link in the chat — so the row never shows a
  // view with nothing lit for it.
  const filesShown = filesEnabled && (fileTabs.has(sessionId) || tab === "files");
  if (filesShown) fileTabs.add(sessionId);
  const setFilesShown = (on: boolean) => {
    if (on) fileTabs.add(sessionId);
    else {
      pushClosedTab(sessionId, { key: "files" });
      fileTabs.delete(sessionId);
    }
    bump();
  };
  // Drawn while lit, so a view reached any other way — an Atom's saved dock —
  // still has its tab.
  if (settling.get(sessionId) !== tab) settling.delete(sessionId);
  let openNewTabs = newTabs.get(sessionId) ?? [];
  if (isNewTabView(tab) && !openNewTabs.includes(tab) && !settling.has(sessionId)) {
    openNewTabs = [...openNewTabs, tab];
    newTabs.set(sessionId, openNewTabs);
  }
  const newTab = onNewTab ?? (() => {
    const view: NewTabView = `newtab:${++newTabSerial}`;
    newTabs.set(sessionId, [...(newTabs.get(sessionId) ?? []), view]);
    onChange(view);
    bump();
  });
  const docs = useDocTabs(sessionId);
  // Leaving a doc tab saves its editor, as leaving a Page in Spaces does.
  const litDoc = useRef<DocView | null>(null);
  useEffect(() => {
    const last = litDoc.current;
    litDoc.current = isDocView(tab) ? tab : null;
    if (last && last !== tab) flushDoc(sessionId, last);
  }, [tab, sessionId]);
  // From anywhere, whatever else is open: the chord every browser gives it.
  useHotkey("browser.newTab", newTab, { enabled: active && !onNewTab });

  const present: Item[] = [
    ...(!hideChat ? [{
      key: "chat",
      icon:
        working && tab !== "chat" ? (
          <Orb state="working" label="Working" size={16} />
        ) : (
          chatIcon ?? <ChatBubbleOvalLeftIcon className={MARK} />
        ),
      label: title,
      active: tab === "chat",
      pick: () => onChange("chat"),
      close: closeChat,
      rename,
    }] : []),
    ...(extraTab ? [extraTab] : []),
    ...openNewTabs.map((view) => ({
      key: view,
      icon: <PlusOutline18 className="size-3.5 shrink-0 text-muted-foreground" />,
      label: "New tab",
      active: tab === view,
      pick: () => onChange(view),
      close: () => {
        newTabs.set(sessionId, (newTabs.get(sessionId) ?? []).filter((v) => v !== view));
        bump();
      },
    })),
    ...docs.map((doc) => ({
      key: docView(doc),
      icon: doc.deck
        ? <SlideshowOutline18 className="size-3.5 shrink-0 text-muted-foreground" />
        : <PageOutline18 className="size-3.5 shrink-0 text-muted-foreground" />,
      label: doc.title || (doc.deck ? "Untitled deck" : "Untitled"),
      active: tab === docView(doc),
      pick: () => onChange(docView(doc)),
      close: () => closeDocTab(sessionId, docView(doc)),
    })),
    ...fullTools.filter((view) => view !== "browser").map((view) => ({
      key: view,
      icon: view === "design" && designWorking
        ? <TabActivityOrb description="Agent is using this design" />
        : <SessionToolIcon tab={view} />,
      overlay: view === "design" ? <TabActivityBeam active={designWorking} top /> : undefined,
      label: PANEL_LABELS[view],
      active: tab === view,
      pick: () => onChange(view),
      close: () => { pushClosedTab(sessionId, { key: view }); closeTool(view); },
      fixed: true,
    })),
    ...fullTerminals.map((shell) => ({
      key: terminalView(shell.id),
      icon: <TerminalOutline18 className="size-3.5 shrink-0" />,
      label: terminalLabel(shell),
      active: tab === terminalView(shell.id),
      pick: () => onChange(terminalView(shell.id)),
      close: () => closeTerminal(shell.id),
      fixed: true,
    })),
    ...pages.map((page) => ({
      key: `page:${page.id}`,
      icon: <Favicon tab={page} />,
      label: page.error ? "Can't reach page" : page.title || hostOf(page.url),
      active: tab === "browser" && page.active && !pending,
      // On the top edge: the lit tab's foot runs into the URL row.
      overlay: <AgentBeam tab={page.id} top />,
      pick: () => {
        onChange("browser");
        setPendingTab(sessionId, false);
        if (!page.active) void activateTab(sessionId, page.id);
      },
      close: () => void closeTab(sessionId, page.id),
      duplicate: page.url
        ? () => {
            onChange("browser");
            setPendingTab(sessionId, false);
            void openInBrowser(sessionId, page.url, true).catch(() => undefined);
          }
        : undefined,
    })),
    ...(showPages ? blanks.ids : []).map((id) => ({
      key: `blank:${id}`,
      icon: parkedPages[id] ? <Favicon tab={parkedPages[id]} /> : <GlobeFilledIcon className={MARK} />,
      label: parkedPages[id] ? parkedPages[id].title || hostOf(parkedPages[id].url) : "New tab",
      active: tab === "browser" && blanks.active === id,
      pick: () => {
        onChange("browser");
        activateBlankTab(sessionId, id);
      },
      close: () => closeBlankTab(sessionId, id),
    })),
    ...(files.length === 0 && filesShown
      ? [
          {
            key: "files",
            icon: FOLDER,
            label: "Files",
            active: tab === "files",
            pick: () => onChange("files"),
            close: () => setFilesShown(false),
            fixed: true,
          },
        ]
      : []),
    ...files.map((file, i) => ({
      key: `file:${file.path}`,
      icon: <FileIcon path={file.path} className="size-3.5 shrink-0" />,
      label: fileLabels[i],
      active: tab === "files" && file.path === activeFile,
      pick: () => {
        onChange("files");
        activateFile(sessionId, file.path);
      },
      close: () => closeFile(sessionId, file.path),
    })),
  ];

  const byKey = new Map(present.map((item) => [item.key, item]));
  const before0 = orders.get(sessionId) ?? DEFAULT_ORDER;
  let order = reconcile(before0, [...byKey.keys()]);
  const heir = heirSlots.get(sessionId);
  if (heir) {
    const arrived = order.find((key) => !before0.includes(key));
    if (arrived) order = moveKey(order, arrived, Math.min(heir.at, order.length - 1));
    if (arrived || Date.now() > heir.until) heirSlots.delete(sessionId);
  }
  orders.set(sessionId, order);
  const items = order.map((key) => byKey.get(key)!);
  const asItem = (tab: SiblingTab): Item => ({ ...tab, key: `conv:${tab.key}`, active: !!tab.active, sibling: true });
  const before = (siblings?.before ?? []).map(asItem);
  const row = [...before, ...items, ...(siblings?.after ?? []).map(asItem)];

  const drag = useDragReorder(
    row,
    (item) => item.key,
    (item, _, to) => {
      if (item.sibling) return siblings?.move(item.key.slice("conv:".length), conversationAt(row, item.key, to));
      const ownIndex = to - before.length;
      if (item.key === "chat" && siblings?.moveLead) {
        if (ownIndex < 0) return siblings.moveLead(to);
        if (ownIndex >= items.length) return siblings.moveLead(to - items.length + 1);
      }
      const at = Math.max(0, Math.min(items.length - 1, ownIndex));
      orders.set(sessionId, moveKey(orders.get(sessionId) ?? order, item.key, at));
      bump();
    },
    "x",
  );
  const own = drag.shown.filter((item) => !item.sibling);

  // The browser view with nothing in the row lit for it — its tab shut by ⌘W
  // or by the agent, leaving only new tabs nobody is on, or nothing at all —
  // moves to the tab that sat beside it, as a browser does. A layout effect,
  // so the unlit view is never painted. Safe against a pick in flight:
  // `activateTab` lights its page at once, before Chromium answers.
  const lastRow = useRef<{ keys: TabKey[]; at: number }>({ keys: [], at: -1 });
  const browserUnlit =
    tab === "browser" && loadedPages !== null && !own.some((item) => item.active);
  useLayoutEffect(() => {
    if (!active) return;
    if (!browserUnlit) {
      lastRow.current = {
        keys: own.map((item) => item.key),
        at: own.findIndex((item) => item.active),
      };
      return;
    }
    const { keys, at } = lastRow.current;
    const near = [...keys.slice(0, Math.max(at, 0)).reverse(), ...keys.slice(at + 1)];
    const heir = near.map((key) => own.find((item) => item.key === key)).find(Boolean);
    (heir ?? own[0] ?? row.find((item) => item.sibling))?.pick();
  });

  // ⌘1–⌘8 by position and ⌘9 the last, every browser's numbering, across
  // every conversation the row holds.
  const pickAt = (i: number) => row[i]?.pick();
  useDigitHotkey("tab.pick", (slot) => pickAt(slot === 8 ? row.length - 1 : slot), { enabled: active && stepChords });
  // ⌘⇧[ and ⌘⇧], wrapping at the ends the way a browser's do.
  const step = (delta: number) => {
    const at = row.findIndex((item) => item.active);
    pickAt((at + delta + row.length) % row.length);
  };
  useHotkey("tab.prev", () => step(-1), { enabled: active && stepChords });
  useHotkey("tab.next", () => step(1), { enabled: active && stepChords });

  // ⌘⇧T, every browser's chord. Puts the tab back and leaves the reader where
  // they are; a page comes back parked in a blank and loads when picked.
  const reopen = () => {
    const entry = popClosedTab(sessionId);
    if (!entry) return;
    let key = entry.key;
    const tool = availableTools.find((view) => view === key);
    if (tool) restoreTool(tool);
    else if (PANEL_TABS.some((view) => view === key)) return;
    else if (key === "files") setFilesShown(true);
    else if (key.startsWith("file:")) reopenFile(sessionId, key.slice("file:".length));
    else {
      key = `blank:${addBlankTab(sessionId, entry.page)}`;
      if (repoTabs && !fullBrowser) {
        if (entry.at !== undefined) restoreTool("browser");
        else openTool("browser");
      }
    }
    if (entry.at !== undefined) {
      orders.set(sessionId, moveKey(orders.get(sessionId) ?? order, key, entry.at));
    }
    bump();
  };
  useHotkey("tab.reopen", reopen, { enabled: active });

  // Closing the tab on screen moves to the one beside it in this row, as a
  // browser does, rather than to whatever its own kind would pick.
  // Closing the last file is the exception: Files takes its slot, so the
  // reader stays in that view. A browser tab simply goes.
  // Another conversation's tab, or this one's chat standing for it, closes the
  // conversation, which picks its own heir.
  const closeAt = (i: number) => {
    const item = drag.shown[i];
    if (item.sibling || item.key === "chat") return item.close?.();
    const at = own.indexOf(item);
    const last = item.key.startsWith("file:") && files.length === 1;
    if (item.active && !last) (own[at - 1] ?? own[at + 1] ?? before.at(-1))?.pick();
    item.close?.();
    markClosedSlot(sessionId, item.key, at);
  };

  useEffect(() => {
    if (!active) return;
    closeActive = () => {
      const i = drag.shown.findIndex((item) => item.active && item.close && item.key !== "chat");
      if (i === -1) return false;
      closeAt(i);
      return true;
    };
    return () => {
      closeActive = null;
    };
  });

  const plusClass =
    "flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground disabled:opacity-50";

  return (
    // Aligned on every row, not a lone tab alone: aligned only when alone, the
    // row slid across on every switch between one tab and several.
    <TabStrip listRef={drag.list} visible={active} alignX={alignX} railInset bare={bare} label={label ?? (bare ? "Task views" : undefined)}>
      {drag.shown.map((item, i) => (
        <ItemTab
          // Per session, so a rename left open does not follow the reader.
          // Per session, so a switch remounts the row rather than gliding the
          // lit tab as if the reader had picked one.
          key={item.sibling ? item.key : `${item.key}:${sessionId}`}
          icon={item.icon}
          overlay={item.overlay}
          label={item.label}
          active={item.active}
          fixed={item.fixed}
          onPick={item.pick}
          rename={item.rename}
          onClose={item.close && (() => closeAt(i))}
          onDuplicate={item.duplicate}
          onPointerDown={(e) => drag.start(e, i)}
          transform={drag.offset(i)}
          held={drag.drag?.from === i}
          gliding={!!drag.drag && drag.drag.from !== i}
        />
      ))}
      {/* Last, after every tab, where a browser keeps it. Past the items, so
          the drag hook leaves it alone. */}
      <Tooltip delayDuration={TIP_DELAY}>
        <TooltipTrigger asChild>
          <button type="button" aria-label="New tab" onClick={newTab} className={plusClass}>
            <PlusOutline18 className="size-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          New tab
          <ShortcutKeys ids={["browser.newTab"]} />
        </TooltipContent>
      </Tooltip>
    </TabStrip>
  );
}

/// A page or an open file. Shrinks with the others, the way a browser's tabs
/// do: full width while active, down to 100px for the rest and past that to
/// its icon. A container, so the close cross and the label can answer to the
/// tab's own width.
export function ItemTab({
  icon,
  label,
  active,
  onPick,
  onClose,
  onDuplicate,
  onPointerDown,
  transform,
  held = false,
  gliding = false,
  fixed = false,
  plain: plainAsked = false,
  hint,
  rename,
  overlay,
}: {
  icon: React.ReactNode;
  /// Drawn over the whole tab, out of the row's flow: the agent's beam.
  overlay?: React.ReactNode;
  label: string;
  active: boolean;
  onPick: () => void;
  /// Absent on the view tabs, which are never closed.
  onClose?: () => void;
  /// A browser page's right-click Duplicate tab.
  onDuplicate?: () => void;
  onPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void;
  transform?: string;
  held?: boolean;
  gliding?: boolean;
  /// Sized by its own label rather than by the row: Browser, Diff and Files.
  /// Ignored in a titlebar strip, where every tab is one width.
  fixed?: boolean;
  /// A delayed tooltip naming the chords that move through this tab's row —
  /// the only place the header says they exist.
  hint?: React.ReactNode;
  /// Drawn as its icon and label alone, with no pill and sized to its label.
  /// Ignored in a titlebar strip, where a lone tab is still a tab, the way a
  /// browser draws one page.
  plain?: boolean;
  /// Double-click, or Enter on the active tab, edits this in place of the label.
  rename?: Rename;
}) {
  const [renaming, setRenaming] = useState(false);
  const lastClick = useRef(-Infinity);
  // Closed by the tab going inactive, not only by blur: the drag hook cancels
  // the press on another tab, so focus never leaves the field.
  if (renaming && !active) setRenaming(false);
  const strip = useInStrip();
  const plain = plainAsked && !strip;
  const lit = strip && active;
  // A div rather than a button, since the close control sits inside it.
  const tab = (
    <ContextMenuTrigger asChild disabled={!onDuplicate}>
    <div
      role="tab"
      aria-selected={active}
      aria-label={label}
      tabIndex={0}
      onClick={(e) => {
        onPick();
        // Counted here rather than on `dblclick`, which WebKit never fires
        // once the drag hook has cancelled the press's pointerdown.
        // Only presses on a tab already active count, so a double-click
        // that picks a tab does not also start renaming it.
        if (rename && active && e.timeStamp - lastClick.current < 400) setRenaming(true);
        lastClick.current = active ? e.timeStamp : -Infinity;
      }}
      onKeyDown={(e) => {
        // Not a key meant for the close cross inside.
        if (e.target !== e.currentTarget) return;
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        if (rename && active && e.key === "Enter") setRenaming(true);
        else onPick();
      }}
      // Middle-click closes. `auxClick`, or a press begun on one tab and
      // released on another closes the wrong one.
      onAuxClick={(e) => {
        if (e.button !== 1 || !onClose) return;
        e.preventDefault();
        onClose();
      }}
      onPointerDown={onPointerDown}
      style={{ transform }}
      data-lit={lit ? "" : undefined}
      data-held={strip && held ? "" : undefined}
      className={cn(
        "group relative flex cursor-default items-center gap-1.5 pl-2 text-ui select-none",
        strip ? "tab-strip" : "h-7 rounded-md",
        "transition-[color,background-color,min-width] duration-150 ease-out",
        onClose ? "pr-1" : "pr-2",
        // In a titlebar strip every tab is one width, lit or not, short label
        // or long, and all give way together, as a browser's do.
        strip
          ? cn("basis-44", icon ? "min-w-6" : "min-w-[100px]")
          : fixed || plain
          ? "shrink-0"
          : // A tab with no icon to shrink to stops at 100px.
            cn(
              "basis-44",
              active ? "min-w-44" : icon ? "min-w-6" : "min-w-[100px]",
            ),
        // Only a tab sized by the row; a container's width ignores its
        // content, which would collapse a fixed one to its padding.
        (strip || (onClose && !fixed)) && "@container",
        // Off the strip, raised out of it as the segmented control's thumb
        // is: the browser tab's picture small.
        plain || lit
          ? "text-foreground"
          : !strip && (active || held)
          ? "bg-surface-thumb text-foreground shadow-(--shadow-button) ring-1 ring-hairline dark:shadow-none"
          : "text-muted-foreground hover:text-foreground",
        held && "z-10",
        gliding && "transition-[color,background-color,min-width,transform]",
      )}
    >
      {overlay}
      {icon}
      {renaming && rename ? (
        <TitleInput title={rename.title} label={rename.label} onSave={rename.save} onDone={() => setRenaming(false)} />
      ) : (
      /* Faded rather than ellipsed, so a cut title still reads as a word. */
      <span
        className={cn(
          "min-w-0 flex-1 overflow-hidden whitespace-nowrap @max-[40px]:hidden",
          // Only where the row can cut it: a fixed label is never short of room.
          (strip || (!fixed && !plain)) &&
            "mask-[linear-gradient(to_right,black_calc(100%-1.25rem),transparent)]",
        )}
      >
        {label}
      </span>
      )}
      {/* No tooltip: a cross on a tab says what it does, the way it does in
          every browser. */}
      {onClose && (
        <button
          type="button"
          aria-label={`Close ${label}`}
          onClick={(e) => {
            // Or closing a background tab would pick it on the way out.
            e.stopPropagation();
            onClose();
          }}
          className={cn(
            "tab-close shrink-0 cursor-pointer rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground @max-[100px]:hidden",
            // A row of crosses is a row of things to press by accident: on
            // hover alone, the lit tab's too, as a browser's strip does.
            active && !strip ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
          )}
        >
          <X className="size-3" strokeWidth={2} />
        </button>
      )}
    </div>
    </ContextMenuTrigger>
  );
  return (
    <TabMenu onDuplicate={onDuplicate}>
      {hint ? (
        <Tooltip delayDuration={TIP_DELAY}>
          <TooltipTrigger asChild>{tab}</TooltipTrigger>
          <TooltipContent side="bottom">{hint}</TooltipContent>
        </Tooltip>
      ) : (
        tab
      )}
    </TabMenu>
  );
}

type Rename = { title: string; save: (title: string) => void; label?: string };

/// The title being renamed. Enter or blur saves, Escape cancels, and an empty
/// or unchanged title saves nothing.
export function TitleInput({
  title,
  onSave,
  onDone,
  label = "Session title",
}: {
  title: string;
  onSave: (title: string) => void;
  onDone: () => void;
  label?: string;
}) {
  // Escape unmounts the field, and a blur fired on the way out would otherwise
  // save what Escape meant to throw away.
  const done = useRef(false);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    const next = value?.trim();
    if (next && next !== title) onSave(next);
    onDone();
  };
  const [value, setValue] = useState(title);

  // Sized by an invisible copy of its own text in the same grid cell, so it
  // opens exactly as wide as the title it replaces. `size` alone counts
  // average glyphs and leaves a gap that pushes the row along.
  return (
    <span className="inline-grid min-w-0 grid-cols-[minmax(0,max-content)]">
      <span aria-hidden className="invisible col-start-1 row-start-1 overflow-hidden whitespace-pre pr-0.5">
        {value}
      </span>
    <input
      autoFocus
      // Or its default 20-character width props the track open.
      size={1}
      value={value}
      onChange={(e) => setValue(e.currentTarget.value)}
      aria-label={label}
      // Caret at the end rather than the whole title selected: a rename is
      // usually an edit, and one stray key would otherwise erase the lot.
      onFocus={(e) => e.currentTarget.setSelectionRange(title.length, title.length)}
      onBlur={() => finish(value)}
      // Or a press in the field starts dragging the tab.
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // Typing is kept from the app's bare chords, and Escape from the
        // window: unhandled, it takes a fullscreen window back to windowed.
        // ⌘ chords pass, so ⌘T still opens a tab.
        if (!e.metaKey) e.stopPropagation();
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.preventDefault();
          finish(null);
        }
      }}
      className="col-start-1 row-start-1 w-full min-w-0 bg-transparent text-foreground outline-none"
    />
    </span>
  );
}
