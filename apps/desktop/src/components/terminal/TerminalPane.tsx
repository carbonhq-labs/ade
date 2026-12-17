import { useWorkspacePreview } from "@/components/WorkspacePreview";
import { WorkspaceData } from "@/components/workspace/data";
import PrStateIcon from "@/components/PrStateIcon";
import { useContext, useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState, useSyncExternalStore, type ComponentProps, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";
import { PANEL_LABELS, PanelRefreshButton, type PanelTab } from "@/components/RightPanel";
import { terminalLabel, type TerminalTab } from "@/lib/sessionDock";
import { SessionToolIcon } from "@/components/layout/SessionToolTab";
import { useHotkey } from "@/hooks/useHotkey";
import { Maximize2, Plus, X } from "lucide-react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";

import { PanelCard } from "@/components/layout/AppShell";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { ItemTab } from "@/components/layout/ViewTabs";
import TabStrip from "@/components/layout/TabStrip";
import AgentBeam from "@/components/browser/AgentBeam";
import Favicon, { hostOf } from "@/components/browser/Favicon";
import GlobeFilledIcon from "@/components/icons/GlobeFilledIcon";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useDragReorder } from "@/hooks/useDragReorder";
import {
  activateBlankTab, activateTab, closeBlankTab, closeTab, openInBrowser, setPendingTab,
  useBlankTabs, useBrowserTabs, useParkedTabs, usePendingTab,
} from "@/lib/browser";
import { moveKey, reconcile, type TabKey } from "@/lib/tabOrder";
import { TerminalOutline18 } from "@/components/icons/nucleo/TerminalOutline18";
import { useResizable, useViewportWidth } from "@/components/ResizeHandle";
import { chordFor } from "@/hooks/useShortcuts";
import { IS_MAC, IS_WINDOWS } from "@/lib/platform";
import { invoke } from "@/lib/transport";

export type TerminalControls = {
  addFull: () => void;
  close: (id: string) => void;
  selectSide: (id: string) => void;
};
type Frame = { start: number; data: string; exited: boolean; end: number };

function call<T>(cmd: string, sessionId: string, args: Record<string, unknown>) {
  // The desktop bridge supplies its installation identity. A standalone browser keeps its own.
  let owner: string | undefined;
  if (!("__TAURI_INTERNALS__" in window)) {
    owner = localStorage.getItem("carbon.terminal.owner") ?? undefined;
    if (!owner) {
      owner = crypto.randomUUID();
      localStorage.setItem("carbon.terminal.owner", owner);
    }
  }
  return invoke<T>(cmd, { sessionId, owner, ...args });
}

function toggleKey(e: globalThis.KeyboardEvent) {
  const chord = chordFor("terminal.toggle");
  return (
    chord &&
    e.key.toLowerCase() === chord.key.toLowerCase() &&
    (IS_MAC ? e.metaKey : e.ctrlKey) === chord.meta &&
    e.altKey === chord.alt &&
    e.shiftKey === chord.shift
  );
}

function routeKey(e: KeyboardEvent) {
  if (!appKey(e.nativeEvent) && !e.metaKey) e.stopPropagation();
}

/// Keep shell control keys and terminal copy/paste while letting Windows app chords escape.
function appKey(e: globalThis.KeyboardEvent): boolean {
  return !!toggleKey(e) || (IS_WINDOWS && e.ctrlKey && e.shiftKey && !e.altKey &&
    !e.metaKey && !["c", "v"].includes(e.key.toLowerCase()));
}

function Shell({ sessionId, id, outlet }: { sessionId: string; id: string; outlet: HTMLElement | null }) {
  const [surface] = useState(() => {
    const node = document.createElement("div");
    node.className = "flex min-h-0 min-w-0 flex-1 flex-col p-2";
    return node;
  });
  useLayoutEffect(() => {
    if (!outlet) return;
    outlet.appendChild(surface);
    surface.querySelector("textarea")?.focus();
    return () => surface.remove();
  }, [surface, outlet]);
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("");
  useEffect(() => {
    const el = host.current!;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: getComputedStyle(el).getPropertyValue("--font-mono").trim() || "monospace",
      disableStdin: true,
      scrollback: 5000,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    term.attachCustomKeyEventHandler((e) => !appKey(e));
    let live = true;
    let ready = false;
    let sentSize = "";
    let pendingInput = "";
    let writing = false;
    const updateTheme = () => {
      const style = getComputedStyle(el);
      term.options.theme = {
        background: style.backgroundColor,
        foreground: style.color,
        cursor: style.color,
      };
    };
    updateTheme();
    const colors = new MutationObserver(updateTheme);
    colors.observe(document.documentElement, { attributes: true });
    async function sendInput(data: string) {
      if (!ready) return;
      pendingInput += data;
      if (writing) return;
      writing = true;
      try {
        while (pendingInput) {
          const batch = pendingInput;
          pendingInput = "";
          await call("terminal_write", sessionId, { id, data: batch });
        }
      } catch (e) {
        pendingInput = "";
        if (live) setStatus(String(e));
      } finally {
        writing = false;
      }
    }
    function resize() {
      if (!el.clientWidth || !el.clientHeight) return;
      fit.fit();
      const next = term.cols + "x" + term.rows;
      if (ready && sentSize !== next) {
        sentSize = next;
        void call("terminal_resize", sessionId, { id, cols: term.cols, rows: term.rows }).catch((e) => {
          if (live) {
            sentSize = "";
            setStatus(String(e));
          }
        });
      }
    }
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    const input = term.onData((data) => void sendInput(data));
    // Keep the shell's bytes off the shared event stream. Reattach with the last acknowledged offset.
    async function read() {
      let offset = 0;
      let replayEnd: number | undefined;
      while (live) {
        try {
          const frame = await call<Frame>("terminal_read", sessionId, { id, offset, wait: ready });
          if (!live) return;
          replayEnd ??= frame.end;
          if (frame.start !== offset) term.reset();
          const data = Uint8Array.from(atob(frame.data), (c) => c.charCodeAt(0));
          if (data.length) await new Promise<void>((done) => term.write(data, done));
          if (!live) return;
          offset = frame.start + data.length;
          if (frame.exited) {
            term.options.disableStdin = true;
            ready = false;
            setStatus("Shell exited.");
            return;
          }
          if (offset >= replayEnd && !ready) {
            ready = true;
            term.options.disableStdin = false;
            resize();
          }
          setStatus("");
        } catch (e) {
          if (!live) return;
          ready = false;
          term.options.disableStdin = true;
          sentSize = "";
          replayEnd = undefined;
          setStatus(String(e));
          if (String(e).includes("Terminal tab closed")) return;
          await new Promise((done) => setTimeout(done, 1200));
        }
      }
    }
    resize();
    term.focus();
    void read();
    return () => {
      live = false;
      observer.disconnect();
      colors.disconnect();
      input.dispose();
      term.dispose();
    };
  }, [sessionId, id]);
  return createPortal(
    <>
      <div
        className="min-h-0 min-w-0 flex-1 overflow-hidden bg-background text-foreground"
        ref={host}
        onKeyDown={routeKey}
      />
      {status && (
        <p role="status" className="px-2 py-1 text-ui text-muted-foreground">
          {status}
        </p>
      )}
    </>, surface
  );
}

const selectedTabs = new Map<string, string>();

/// Each session's side row as the reader dragged it. In memory, like the titlebar's.
const sideOrders = new Map<string, TabKey[]>();

type SideItem = {
  key: TabKey;
  icon: ReactNode;
  label: string;
  active: boolean;
  pick: () => void;
  close?: () => void;
  duplicate?: () => void;
  overlay?: ReactNode;
  /// What + opens beside this tab while it is lit.
  kind: "browser" | "terminal" | "tool";
};

const MARK = "size-4 shrink-0 text-muted-foreground";
const PLUS =
  "flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground disabled:opacity-50";

type PaneProps = {
  sessionId: string;
  /// Whose pages the browser view shows; the row lists each as a tab of its own.
  browserSession: string;
  rail: HTMLDivElement | null;
  sideOpen: boolean;
  fullHost: HTMLElement | null;
  fullTabs: TerminalTab[];
  fullId?: string;
  controls: Ref<TerminalControls>;
  /// Opens one full-view shell on mount, then calls back: how a New tab's
  /// Terminal reaches a pane that was not mounted to take `addFull`.
  openFull?: () => void;
  expandTerminal?: (tab: TerminalTab, hasSideShells: boolean) => void;
  onTerminalList: (tabs: TerminalTab[]) => void;
  contentHost: (node: HTMLDivElement | null) => void;
  terminals: boolean;
  views: PanelTab[];
  previewPullId?: string;
  selectedView: PanelTab | null;
  refresh: ComponentProps<typeof PanelRefreshButton> | null;
  showView: (view: PanelTab) => void;
  expandView?: (view: PanelTab) => void;
  closeView: (view: PanelTab) => void;
  showTerminal: () => void;
  hide: () => void;
  /// A tab pinned ahead of every other, with no close: the Atom page's details.
  /// While lit, its body is portalled into `contentHost` like a tool's.
  lead?: { label: string; icon: ReactNode; active: boolean; pick: () => void; expand?: () => void };
};

const LEAD: TabKey = "lead";
const noUpdates = () => () => {};
const noVersion = () => 0;

export default function TerminalPane({
  sessionId, browserSession, rail, contentHost, terminals, views, selectedView, refresh, previewPullId,
  showView, expandView, closeView, showTerminal, hide, sideOpen, fullHost, fullTabs, fullId, controls, expandTerminal, onTerminalList,
  openFull, lead,
}: PaneProps) {
  // What the pane draws in `contentHost` rather than a shell.
  const preview = useWorkspacePreview();
  const workspace = useContext(WorkspaceData);
  const livePull = workspace?.pullOwner === (previewPullId ?? sessionId) ? workspace.pulls[0] : undefined;
  const threads = preview?.isAtom(sessionId) ? preview.threadDock : null;
  useSyncExternalStore(preview?.threadDock.subscribe ?? noUpdates, preview?.threadDock.version ?? noVersion);
  const viewing = !!selectedView || !!lead?.active;
  const [tabs, setTabs] = useState<TerminalTab[]>([]);
  const [active, setActive] = useState("");
  const [sideOutlet, setSideOutlet] = useState<HTMLDivElement | null>(null);
  const sideTabs = tabs.filter((t) => !fullTabs.some((full) => full.id === t.id));
  const needsShells = terminals || fullTabs.length > 0;
  const sideTab = sideTabs.find((t) => t.id === active) ?? sideTabs[0];
  const expand = lead?.active ? lead.expand
    : selectedView && expandView ? () => expandView(selectedView)
    : !selectedView && sideTab && expandTerminal ? () => expandTerminal(sideTab, sideTabs.length > 1)
    : undefined;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const overlay = useViewportWidth() < 960;
  const { style, handle } = useResizable({
    storageKey: "carbon.terminal.width",
    initial: 420,
    min: 240,
    edge: "left",
    label: "Side tab width",
    pane: "terminal",
    publish: sideOpen && !overlay,
    // Leave room for the navigation and session controls on the same rail.
    floor: 440,
  });
  const mounted = useRef(false);
  const lastLit = useRef<TabKey | null>(null);
  function select(id: string) {
    selectedTabs.set(sessionId, id);
    setActive(id);
  }
  async function load(additional: boolean, current: () => boolean, full = false) {
    setBusy(true);
    setError("");
    const id = crypto.randomUUID();
    try {
      const next = await call<TerminalTab[]>("terminal_open", sessionId, { id, additional });
      if (!current()) return;
      setTabs(next);
      onTerminalList(next);
      if (full) {
        const created = next.find((t) => t.id === id);
        if (created) expandTerminal?.(created, next.some((t) => t.id !== id && !fullTabs.some((f) => f.id === t.id)));
        return;
      }
      const prior = selectedTabs.get(sessionId);
      select(additional ? id : (next.find((t) => t.id === prior)?.id ?? next[0].id));
      if (additional) showTerminal();
    } catch (e) {
      if (current())
        setError(
          String(e).includes("unknown command terminal_open")
            ? "Update the Carbon server for this session to use terminal tabs."
            : String(e),
        );
    } finally {
      if (current()) setBusy(false);
    }
  }
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!needsShells || tabs.length) return;
    let current = true;
    void load(false, () => current);
    return () => { current = false; };
  }, [sessionId, needsShells]);
  async function close(id: string) {
    setBusy(true);
    setError("");
    try {
      await call("terminal_close", sessionId, { id });
      if (!mounted.current) return;
      const next = tabs.filter((t) => t.id !== id);
      setTabs(next);
      onTerminalList(next);
      if (!next.length) {
        selectedTabs.delete(sessionId);
      } else if (selectedTabs.get(sessionId) === id) {
        const index = tabs.findIndex((tab) => tab.id === id);
        select((next[index] ?? next[next.length - 1]).id);
      }
    } catch (e) {
      if (mounted.current) setError(String(e));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  // A ref, not the effect alone: a mount effect runs twice under StrictMode,
  // and each run would open a shell.
  const fullAsked = useRef(false);
  useEffect(() => {
    if (!openFull || fullAsked.current) return;
    fullAsked.current = true;
    void load(true, () => mounted.current, true).finally(() => {
      fullAsked.current = false;
      openFull();
    });
    // Once per request: the parent clears `openFull` when it is answered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!openFull]);
  useImperativeHandle(controls, () => ({
    addFull: () => { if (!busy) void load(true, () => mounted.current, true); },
    close: (id) => { if (!busy) void close(id); },
    selectSide: select,
  }));
  const pages = useBrowserTabs(browserSession) ?? [];
  const pending = usePendingTab(browserSession);
  const blanks = useBlankTabs(browserSession);
  const parkedPages = useParkedTabs(browserSession);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  const onBrowser = selectedView === "browser";
  const showBrowser = () => { if (!onBrowser) showView("browser"); };
  const newBrowserTab = () => {
    showBrowser();
    setPendingTab(browserSession, true);
  };
  const newTerminal = () => void load(true, () => mounted.current);

  // The browser view is one tab per page, as the titlebar draws it. With
  // nothing open it keeps a stand-in, so the view can still be reached and shut.
  const browserItems = (): SideItem[] => {
    const items: SideItem[] = [
      ...pages.map((page): SideItem => ({
        key: `page:${page.id}`,
        icon: <Favicon tab={page} />,
        label: page.error ? "Can't reach page" : page.title || hostOf(page.url),
        active: onBrowser && page.active && !pending,
        overlay: <AgentBeam tab={page.id} top />,
        pick: () => {
          showBrowser();
          setPendingTab(browserSession, false);
          if (!page.active) void activateTab(browserSession, page.id);
        },
        close: () => void closeTab(browserSession, page.id),
        duplicate: page.url
          ? () => {
              showBrowser();
              setPendingTab(browserSession, false);
              void openInBrowser(browserSession, page.url, true).catch(() => undefined);
            }
          : undefined,
        kind: "browser",
      })),
      ...blanks.ids.map((id): SideItem => ({
        key: `blank:${id}`,
        icon: parkedPages[id] ? <Favicon tab={parkedPages[id]} /> : <GlobeFilledIcon className={MARK} />,
        label: parkedPages[id] ? parkedPages[id].title || hostOf(parkedPages[id].url) : "New tab",
        active: onBrowser && blanks.active === id,
        pick: () => {
          showBrowser();
          activateBlankTab(browserSession, id);
        },
        close: () => closeBlankTab(browserSession, id),
        kind: "browser",
      })),
    ];
    if (items.length) return items;
    return [{
      key: "browser", icon: <SessionToolIcon tab="browser" />, label: PANEL_LABELS.browser,
      active: onBrowser, pick: () => showView("browser"), close: () => closeView("browser"), kind: "browser",
    }];
  };
  const present: SideItem[] = [
    ...(lead ? [{ key: LEAD, icon: lead.icon, label: lead.label, active: lead.active, pick: lead.pick, kind: "tool" as const }] : []),
    ...views.flatMap((view): SideItem[] => {
      if (view === "browser") return browserItems();
      if (view === "threads" && threads) {
        const tabs = threads.tabs(sessionId);
        return tabs.map(tab => ({
          ...tab, active: selectedView === view && tab.active, kind: "tool",
          pick: () => { tab.pick(); showView(view); },
          close: () => { tab.close(); if (tabs.length === 1) closeView(view); },
        }));
      }
      const pull = view === "pr" && preview ? preview.pullTab(previewPullId ?? sessionId) ??
        (livePull && { label: "#" + livePull.number, icon: <PrStateIcon pr={livePull} className="size-3.5"/> }) : undefined;
      return [{
        key: view, icon: pull?.icon ?? <SessionToolIcon tab={view} />, label: pull?.label ?? PANEL_LABELS[view],
        active: selectedView === view, pick: () => showView(view), close: () => closeView(view), kind: "tool",
      }];
    }),
    ...sideTabs.map((tab): SideItem => ({
      key: `term:${tab.id}`,
      icon: <TerminalOutline18 className="size-3.5 shrink-0" />,
      label: terminalLabel(tab),
      active: !viewing && tab.id === sideTab?.id,
      pick: () => { select(tab.id); showTerminal(); },
      close: busy ? undefined : () => void close(tab.id),
      kind: "terminal",
    })),
  ];
  const byKey = new Map(present.map((item) => [item.key, item]));
  const prevOrder = sideOrders.get(sessionId) ?? [];
  let order = reconcile(prevOrder, [...byKey.keys()]);
  // A tab that opens lit — from +, ⌘T or the agent — lands beside the one the
  // reader was on, as a browser places a page opened from another.
  const arrived = order.find((key) => !prevOrder.includes(key) && byKey.get(key)!.active);
  const from = lastLit.current ? order.indexOf(lastLit.current) : -1;
  if (arrived && from !== -1) order = moveKey(order, arrived, order.indexOf(arrived) < from ? from : from + 1);
  if (lead) order = [LEAD, ...order.filter((key) => key !== LEAD)];
  sideOrders.set(sessionId, order);
  const items = order.map((key) => byKey.get(key)!);
  const drag = useDragReorder(items, (item) => item.key, (item, _, to) => {
    if (item.key === LEAD) return;
    sideOrders.set(sessionId, moveKey(sideOrders.get(sessionId) ?? order, item.key, lead ? Math.max(1, to) : to));
    bump();
  }, "x");
  const lit = items.find((item) => item.active);
  if (lit) lastLit.current = lit.key;

  // Closing the tab on screen moves to the one beside it, as a browser does.
  const closeAt = (i: number) => {
    const item = drag.shown[i];
    if (item.active) (drag.shown[i - 1] ?? drag.shown[i + 1])?.pick();
    item.close?.();
  };

  const step = (delta: number) => {
    if (!items.length) return;
    const at = items.findIndex((item) => item.active);
    items[(at + delta + items.length) % items.length].pick();
  };
  useHotkey("panel.tab.prev", () => step(-1), { enabled: sideOpen && items.length > 0 });
  useHotkey("panel.tab.next", () => step(1), { enabled: sideOpen && items.length > 0 });
  return (
    <>
    {sideOpen && <PanelCard
      className={overlay ? "absolute right-2 top-(--titlebar-h) bottom-2 z-20" : undefined}
      resizeHandle={handle}
    >
      <aside
        aria-label={selectedView ? PANEL_LABELS[selectedView] : lead?.active ? lead.label : terminals ? "Terminal" : "Side pane"}
        aria-busy={busy}
        style={style}
        className="flex min-w-0 flex-col bg-background"
      >
        {rail && createPortal(
          <div style={style} className="flex h-(--titlebar-h) min-w-0 items-center gap-1 px-1">
            <TabStrip listRef={drag.list} label="Side tabs">
              {drag.shown.map((item, i) => (
                <ItemTab
                  key={item.key}
                  icon={item.icon}
                  overlay={item.overlay}
                  label={item.label}
                  active={item.active}
                  onPick={item.pick}
                  onClose={item.close && (() => closeAt(i))}
                  onDuplicate={item.duplicate}
                  onPointerDown={item.key === LEAD ? undefined : (e) => drag.start(e, i)}
                  transform={drag.offset(i)}
                  held={drag.drag?.from === i}
                  gliding={!!drag.drag && drag.drag.from !== i}
                />
              ))}
              {/* After the last tab, where a browser keeps it. It opens the
                  kind of tab that is lit; on a tool, it asks which. */}
              {lit?.kind === "browser" ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button type="button" aria-label="New browser tab" onClick={newBrowserTab} className={PLUS}>
                      <Plus className="size-3.5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">New browser tab</TooltipContent>
                </Tooltip>
              ) : lit?.kind === "terminal" ? (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button type="button" aria-label="New terminal" disabled={busy} onClick={newTerminal} className={PLUS}>
                      <Plus className="size-3.5" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">New terminal</TooltipContent>
                </Tooltip>
              ) : (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" aria-label="Add a tab" className={PLUS}>
                      <Plus className="size-3.5" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-auto min-w-40">
                    {threads && <DropdownMenuItem onSelect={() => { threads.list(sessionId); showView("threads"); }}>
                      <SessionToolIcon tab="threads" className={MARK} />Threads
                    </DropdownMenuItem>}
                    <DropdownMenuItem onSelect={newBrowserTab}>
                      <GlobeFilledIcon className={MARK} />
                      Browser tab
                    </DropdownMenuItem>
                    <DropdownMenuItem disabled={busy} onSelect={newTerminal}>
                      <TerminalOutline18 className="size-4 shrink-0 text-muted-foreground" />
                      Terminal
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </TabStrip>
            {selectedView && refresh && <PanelRefreshButton {...refresh} />}
            {expand && <HeaderIconButton label="Open full view" disabled={!viewing && busy} onClick={expand}>
              <Maximize2 className="size-4" />
            </HeaderIconButton>}
            <HeaderIconButton label={viewing || !terminals ? "Hide side pane" : "Hide terminal"} onClick={hide}>
              <X className="size-4" />
            </HeaderIconButton>
          </div>, rail)}
        <div ref={contentHost} className={viewing ? "@container/diff flex min-h-0 min-w-0 flex-1" : "hidden"} />
        {!viewing && busy && !tabs.length && <p role="status" className="px-2 py-1 text-ui text-muted-foreground">Opening terminal…</p>}
        {error && (
          <p role="alert" className="px-2 py-1 text-ui">
            {error}
          </p>
        )}
        {!viewing && <div ref={setSideOutlet} className="flex min-h-0 flex-1 flex-col" />}
      </aside>
    </PanelCard>}
    {tabs.filter((tab) => tab.id === fullId || (sideOpen && !viewing && tab.id === sideTab?.id)).map((tab) => (
      <Shell key={tab.id} id={tab.id} sessionId={sessionId} outlet={tab.id === fullId ? fullHost : sideOutlet} />
    ))}
    {fullId && error && fullHost && createPortal(<p role="alert" className="px-2 py-1 text-ui">{error}</p>, fullHost)}
    </>
  );
}
