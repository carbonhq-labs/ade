import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Minimize2 } from "lucide-react";
import { TerminalOutline18 } from "@/components/icons/nucleo/TerminalOutline18";

import { HeaderIconButton } from "@/components/layout/IssueTabs";
import { SessionToolBody, SessionToolIcon } from "@/components/layout/SessionToolTab";
import ViewTabs, { closeActiveTab, isNewTabView, settleNewTab, type RowSiblings } from "@/components/layout/ViewTabs";
import NewTab, { type NewTabAction } from "@/components/layout/NewTab";
import DocTabBodies from "@/components/layout/DocTabBodies";
import MorePanel from "@/components/MorePanel";
import PlanPanel from "@/components/PlanPanel";
import { PANEL_LABELS, type PanelTab } from "@/components/RightPanel";
import { openIsFor, refreshActiveDoc, saveActiveDoc, useDocs } from "@/hooks/useDocs";
import { PageHotkeys, useHotkey } from "@/hooks/useHotkey";
import type { PaneState } from "@/hooks/useSessions";
import { Button } from "@/components/ui/button";
import type { TerminalControls } from "@/components/terminal/TerminalPane";
import { activateTab, closeBlankTab, closeTab, navigate, openInBrowser, setPendingTab, useBlankTabs, useBrowserTabs } from "@/lib/browser";
import { isDocView } from "@/lib/docTabs";
import { newDocTab } from "@/lib/newDoc";
import { serverOfPath } from "@/lib/transport";
import { EmbeddedCanvas } from "@/lib/canvasWindow";
import { isTerminalView, terminalLabel, terminalView } from "@/lib/sessionDock";
import { buildTranscript, sessionMedia } from "@/lib/transcript";
import type { AgentEvent, Project, SessionIndexItem } from "@/types/events";
import { usePaneSession } from "@/lib/sessionStore";
import AtomAvatar from "./AtomAvatar";
import {
  ATOM_TOOLS, ATOM_TOOL_BUTTONS, atomChordGates, closeAtomTab, expandAtomTab, expandAtomTerminal,
  reconcileAtomTerminals, returnAtomTab, showAtomTab, showAtomTool, toggleAtomTerminal,
  type AtomDock, type AtomMainTab, type AtomPaneTab, type AtomTool,
} from "./atomDock";
import type { Atom, AtomPresence } from "./types";

const TerminalPane = lazy(() => import("@/components/terminal/TerminalPane"));
const DocsPanel = lazy(() => import("@/components/DocsPanel"));
const BrowserPane = lazy(() => import("@/components/browser/BrowserPane"));
const CanvasEditor = lazy(() => import("@/components/canvases/sdk/CanvasEditor").then(m => ({ default: m.CanvasEditor })));

const NO_EVENTS: AgentEvent[] = [];

/// The tab name for anything the Atom pane shows.
export function atomTabLabel(tab: AtomPaneTab) {
  return tab === "atom" ? "Atom" : tab === "terminal" ? "Terminal" : PANEL_LABELS[tab];
}

/// The titlebar's tool buttons for the Atom page, with Atom details first.
export function AtomToolButtons({ atom, dock, onDock, onOpenTerminal }: {
  atom: Atom;
  dock: AtomDock;
  onDock: (update: (dock: AtomDock) => AtomDock) => void;
  onOpenTerminal?: () => void;
}) {
  return (
    <div role="group" aria-label="Atom tools" className="ml-auto flex shrink-0 items-center gap-0.5">
      {ATOM_TOOL_BUTTONS.map((tab) => (
        <HeaderIconButton key={tab} label={atomTabLabel(tab)}
          expanded={(dock.open && dock.active === tab) || dock.main === tab || (tab === "terminal" && isTerminalView(dock.main))}
          shortcut={tab === "terminal" ? "terminal.toggle" : undefined}
          onClick={tab === "terminal" && onOpenTerminal ? onOpenTerminal : () => onDock((d) => showAtomTool(d, tab))}>
          {tab === "atom" ? <AtomAvatar look={atom.look} presence="idle" size={16} />
            : tab === "terminal" ? <TerminalOutline18 className="size-4" />
            : <SessionToolIcon tab={tab} className="size-4" />}
        </HeaderIconButton>
      ))}
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-4">
      <p className="text-center text-ui text-muted-foreground">{children}</p>
    </div>
  );
}

/// The session tabs and pane controls pointed at the Atom's own conversation.
export default function AtomTools({
  atom, dock, onDock, pane, item, rail, mainHost, viewsHost, siblings, alignX = 0, presence = "idle", visible, details, projects, onStopTask,
  pages = false, openFullTerminal, onNewTab, closeChat,
}: {
  atom: Atom;
  dock: AtomDock;
  onDock: (update: (dock: AtomDock) => AtomDock) => void;
  /// `paneState` for the Atom's session.
  pane: PaneState;
  /// The index entry, which carries links before the transcript loads.
  item: SessionIndexItem | null;
  /// Where the pane's tab row is drawn, in the titlebar over the pane.
  rail: HTMLDivElement | null;
  mainHost: HTMLDivElement | null;
  /// Where the Atom's row is drawn: the titlebar, as a session's row is. Its
  /// chat tab is the Atom's tab; expanded tools join it as a session's do.
  viewsHost: HTMLDivElement | null;
  /// The Atoms page's other tabs, around the Atom's in its row.
  siblings?: RowSiblings;
  /// + and ⌘T: a new Atoms tab.
  onNewTab?: () => void;
  /// Closes the Atoms tab the Atom is shown in.
  closeChat?: () => void;
  alignX?: number;
  /// What the Atom's tab shows of it: thinking, asking, working.
  presence?: AtomPresence;
  /// The page is on screen, so the pane may be.
  visible: boolean;
  /// The Atom tab's body.
  details: ReactNode;
  projects: Project[];
  onStopTask: (taskId: string) => void;
  /// Spaces is on, so a New tab offers Page and Slides.
  pages?: boolean;
  openFullTerminal?: () => void;
}) {
  const sessionId = atom.sessionId;
  const session = usePaneSession(pane.session);
  const events = session?.events ?? NO_EVENTS;
  const open = visible && dock.open;
  const shownSide = (tab: AtomPaneTab) => open && dock.active === tab;
  const shownMain = (tab: AtomMainTab | AtomPaneTab) => visible && dock.main === tab;
  const shown = (tab: AtomPaneTab) => shownSide(tab) || shownMain(tab);
  const selectedView = dock.active === "atom" || dock.active === "terminal" ? null : dock.active;
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const controls = useRef<TerminalControls>(null);
  const [fullTerminalHost, setFullTerminalHost] = useState<HTMLDivElement | null>(null);
  const fullShell = dock.fullTerminals.find((shell) => terminalView(shell.id) === dock.main);

  const { docs, activePath, opened, openedBy } = useDocs(sessionId);
  const activeDoc = docs.find((doc) => doc.path === activePath) ?? null;
  // A markdown link clicked in this Atom's chat brings Docs forward, as in a
  // session; a click anywhere else is another rail's.
  const lastOpened = useRef(opened);
  useEffect(() => {
    const last = lastOpened.current;
    lastOpened.current = opened;
    if (openIsFor(last, { opened, openedBy }, (sid) => sid === sessionId)) onDock((d) => showAtomTool(d, "docs"));
  }, [opened, openedBy, sessionId, onDock]);

  const { subagents, commandTaskIds, resultByCallId, todos } = useMemo(
    () => buildTranscript(events, pane.busy, pane.liveTaskIds),
    [events, pane.busy, pane.liveTaskIds],
  );
  const media = useMemo(() => sessionMedia(events), [events]);
  const backgroundTasks = [...pane.liveTaskIds].some((id) => !commandTaskIds.has(id));
  const canvas = (session?.canvases ?? item?.canvases ?? []).find((file) => !file.archived);

  const refresh = (tab: AtomPaneTab | null) =>
    tab === "docs" && activeDoc ? { onRefresh: () => refreshActiveDoc(sessionId), loading: activeDoc.body.status === "loading" }
    : null;

  // The session rail's chords, aimed at this pane. The Atom page suspends the
  // shell's, so these and the ones inside the pane (`PageHotkeys`) are what
  // answer while it is up; each listens only while its target is on screen.
  const browserTabs = useBrowserTabs(sessionId);
  const blankTabs = useBlankTabs(sessionId);
  const pendingTab = blankTabs.active !== null;
  const gates = atomChordGates({
    visible, dock, browserPages: browserTabs?.length ?? 0, blankTab: pendingTab, docOpen: !!activeDoc,
  });
  useHotkey("terminal.toggle", () => onDock(toggleAtomTerminal), { enabled: gates.terminal, platformOnly: true, page: true });
  // On the Atom's chat: its Browser's lit page first, then the Atoms tab the
  // Atom is shown in. A full view's ⌘W is `App`'s, so this stands down there.
  useHotkey("tab.close", () => {
    if (gates.closeBrowserTab) {
      if (blankTabs.active !== null) return closeBlankTab(sessionId, blankTabs.active);
      const lit = browserTabs?.find((tab) => tab.active);
      if (lit) return void closeTab(sessionId, lit.id);
    }
    closeChat?.();
  }, { enabled: visible && dock.main === "chat" && (gates.closeBrowserTab || !!closeChat), page: true });
  const stepBrowserTab = (delta: number) => {
    if (!browserTabs) return;
    const from = pendingTab ? browserTabs.length : browserTabs.findIndex((tab) => tab.active);
    const next = browserTabs[from + delta];
    if (!next) return;
    if (pendingTab) setPendingTab(sessionId, false);
    if (!next.active) void activateTab(sessionId, next.id);
  };
  const browserStep = { enabled: gates.stepBrowser, skipInTextField: true, page: true };
  useHotkey("subtab.prev", () => stepBrowserTab(-1), browserStep);
  useHotkey("subtab.next", () => stepBrowserTab(1), browserStep);
  useHotkey("panel.refresh", () => {
    if (gates.stepBrowser) {
      if (!pendingTab && browserTabs?.some((tab) => tab.active)) void navigate(sessionId, "reload");
      return;
    }
    const main = dock.main;
    refresh(main === "chat" ? dock.active : isTerminalView(main) || isNewTabView(main) || isDocView(main) ? null : main)?.onRefresh();
  }, { enabled: gates.refresh, page: true });
  useHotkey("doc.save", () => saveActiveDoc(sessionId), { enabled: gates.saveDoc, page: true });

  const body = (tab: AtomTool): ReactNode => {
    switch (tab) {
      case "atom":
        return details;
      case "browser":
        return <BrowserPane sessionId={sessionId} active={shown("browser")}
          mode={dock.full.includes("browser") ? "full" : "panel"} />;
      case "docs":
        return docs.length ? <DocsPanel sessionId={sessionId} active={shown("docs")} /> : <Empty>No documents open.</Empty>;
      case "plan":
        return <PlanPanel sessionId={sessionId} />;
      case "design":
        return canvas
          ? <EmbeddedCanvas.Provider value={true}>
              <CanvasEditor key={`${canvas.project}/${canvas.folder}/${canvas.name}`} file={canvas} projects={projects} collapsed controlsOpen={false} />
            </EmbeddedCanvas.Provider>
          : <Empty>No canvas yet.</Empty>;
      case "more":
        return todos || media.length || subagents.length
          ? <MorePanel todos={todos} live={pane.busy} media={media} sessionId={sessionId}
              subagents={{ runs: subagents, selectedId: dock.subagentId, resultByCallId, live: pane.busy || backgroundTasks,
                onSelect: (id) => onDock((d) => ({ ...d, subagentId: id })), onStopTask }} />
          : <Empty>No task list, pictures or background tasks yet.</Empty>;
      default:
        return null;
    }
  };
  const openTool = (tab: PanelTab) => onDock((d) => showAtomTool(d, tab));
  const closeTool = (tab: PanelTab) => onDock((d) => closeAtomTab(d, tab));
  const expandTool = (tab: PanelTab) => {
    if (tab === "browser" && !pendingTab && !browserTabs?.some((page) => page.active)) setPendingTab(sessionId, true);
    onDock((d) => expandAtomTab(d, tab));
  };
  const mainTab = dock.main;
  const detailsFull = dock.full.includes("atom");
  const fromNewTab = (open: () => void) => () => {
    settleNewTab(sessionId, mainTab);
    open();
  };
  // Kept in Spaces, unlinked: an Atom's folder is no project. Created before
  // the New tab settles, so a refusal leaves it where it was.
  const docFromNewTab = (deck: boolean) => async () => {
    const view = await newDocTab(sessionId, deck, serverOfPath(atom.folder), []);
    settleNewTab(sessionId, mainTab, view);
    onDock((d) => ({ ...d, main: view }));
  };
  const planShown = dock.side.includes("plan") || dock.full.includes("plan");
  const newTabTools: NewTabAction[] = [
    { tool: "terminal", open: fromNewTab(() => controls.current?.addFull()) },
    // Always a fresh page, as a browser's New tab is; `expandTool` would show
    // whatever page is already lit.
    { tool: "browser", open: fromNewTab(() => {
      setPendingTab(sessionId, true);
      onDock((d) => expandAtomTab(d, "browser"));
    }) },
    ...(pages ? [
      { tool: "page" as const, open: docFromNewTab(false) },
      { tool: "slides" as const, open: docFromNewTab(true) },
    ] : []),
    ...(canvas ? [{ tool: "design" as const, open: fromNewTab(() => expandTool("design")) }] : []),
    ...(docs.length ? [{ tool: "docs" as const, open: fromNewTab(() => expandTool("docs")) }] : []),
    ...(planShown ? [{ tool: "plan" as const, open: fromNewTab(() => expandTool("plan")) }] : []),
  ];
  const tools = new Set<AtomTool>(["atom", ...dock.side, ...dock.full]);

  return (
    <PageHotkeys.Provider value={true}>
      <Suspense fallback={null}>
        <TerminalPane
          sessionId={sessionId}
          browserSession={sessionId}
          rail={rail}
          sideOpen={open}
          contentHost={setHost}
          terminals={dock.terminals}
          views={dock.side}
          selectedView={selectedView}
          refresh={refresh(dock.active)}
          showView={openTool}
          closeView={closeTool}
          expandView={expandTool}
          showTerminal={() => onDock((d) => showAtomTab(d, "terminal"))}
          hide={() => onDock((d) => ({ ...d, open: false }))}
          fullHost={fullTerminalHost}
          fullTabs={dock.fullTerminals}
          fullId={visible ? fullShell?.id : undefined}
          controls={controls}
          openFull={openFullTerminal}
          expandTerminal={(shell, hasSideShells) => onDock((d) => expandAtomTerminal(d, shell, hasSideShells))}
          onTerminalList={(tabs) => onDock((d) => reconcileAtomTerminals(d, tabs))}
          lead={detailsFull ? undefined : {
            label: "Atom",
            icon: <AtomAvatar look={atom.look} presence="idle" size={14} />,
            active: dock.active === "atom",
            pick: () => onDock((d) => showAtomTab(d, "atom")),
            expand: () => onDock((d) => expandAtomTab(d, "atom")),
          }}
        />
      </Suspense>
      {viewsHost && createPortal(
        <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
          <ViewTabs active={visible} sessionId={sessionId} title={atom.name} tab={mainTab === "atom" ? null : mainTab}
            chatIcon={<AtomAvatar look={atom.look} presence={presence} size={16} />} siblings={siblings} alignX={alignX}
            onNewTab={onNewTab} closeChat={closeChat}
            label={`${atom.name} tabs`} working={pane.busy} designCanvas={canvas} filesEnabled={false}
            fullTools={dock.full.filter((tab) => tab !== "atom")}
            extraTab={detailsFull ? {
              key: "atom", label: "Atom", icon: <AtomAvatar look={atom.look} presence="idle" size={14} />,
              active: mainTab === "atom", pick: () => onDock((d) => ({ ...d, main: "atom" })),
              close: () => onDock((d) => showAtomTab(d, "atom")),
            } : undefined}
            fullTerminals={dock.fullTerminals}
            closeTerminal={(id) => controls.current?.close(id)}
            availableTools={ATOM_TOOLS} openTool={openTool} closeTool={closeTool}
            restoreTool={(tab) => onDock((d) => expandAtomTab(d, tab, false))}
            // An Atom has no Files, so its row never offers that view.
            onChange={(tab) => tab !== "files" && onDock((d) => ({ ...d, main: tab }))} />
          {mainTab !== "chat" && !isNewTabView(mainTab) && !isDocView(mainTab) && <Button variant="ghost" size="sm" onClick={() => {
            if (fullShell) controls.current?.selectSide(fullShell.id);
            onDock((d) => returnAtomTab(d, mainTab));
          }}><Minimize2 />Exit full view</Button>}
        </div>,
        viewsHost,
      )}
      {mainHost && createPortal(<>
        {fullShell && <div ref={setFullTerminalHost} aria-label={terminalLabel(fullShell)}
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background" />}
        {visible && isNewTabView(mainTab) && (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <NewTab
              key={`${sessionId}/${mainTab}`}
              context="atom"
              active
              cwd={null}
              tools={newTabTools}
              openFile={() => {}}
              openUrl={(url) => {
                settleNewTab(sessionId, mainTab);
                setPendingTab(sessionId, true);
                onDock((d) => expandAtomTab(d, "browser"));
                void openInBrowser(sessionId, url, true).catch(() => undefined);
              }}
              close={() => {
                if (!closeActiveTab()) onDock((d) => ({ ...d, main: "chat" }));
              }}
            />
          </div>
        )}
        <DocTabBodies row={sessionId} tab={mainTab} visible={visible} projects={projects} />
        {[...tools].map((tab) => (
          <SessionToolBody key={tab} side={shownSide(tab) ? host : null} full={shownMain(tab)}>
            <Suspense fallback={null}>{body(tab)}</Suspense>
          </SessionToolBody>
        ))}
      </>, mainHost)}
    </PageHotkeys.Provider>
  );
}
