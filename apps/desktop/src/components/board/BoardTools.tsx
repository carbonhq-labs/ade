import { lazy, Suspense, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { CanvasLibrary } from "@/components/canvases/CanvasLibrary";
import { HeaderIconButton } from "@/components/layout/IssueTabs";
import DocTabBodies from "@/components/layout/DocTabBodies";
import NewTab, { NewTabToolIcon, type NewTabAction } from "@/components/layout/NewTab";
import ViewTabs, { closeActiveTab, isNewTabView, settleNewTab, type RowSiblings, type SiblingTab, type ViewTab } from "@/components/layout/ViewTabs";
import type { PanelTab } from "@/components/RightPanel";
import { useCanvasLibrary } from "@/hooks/useCanvasLibrary";
import { PageHotkeys, useHotkey } from "@/hooks/useHotkey";
import { openInBrowser, setPendingTab } from "@/lib/browser";
import { newDocTab } from "@/lib/newDoc";
import { BOARD_TOOL_ROW } from "@/lib/linkRoute";
import { LOCAL } from "@/lib/transport";
import type { Project } from "@/types/events";

const BrowserPane = lazy(() => import("@/components/browser/BrowserPane"));

export { BOARD_TOOL_ROW };
/// A New tab can be the only Atoms tab, with no Board tab to host tools.
const NEW_TAB_ROW = "atoms-new-tab";
const TOOLS: PanelTab[] = ["browser", "design"];
const EMPTY: PanelTab[] = [];
const noop = () => {};

export function BoardTools({
  active, showTitleTools, viewsHost, mainHost, alignX, siblings, projects, pages, view, setView, onAttach, onOpenTerminal, onNewTab, lead, bare = false,
}: {
  active: boolean;
  showTitleTools: boolean;
  viewsHost: HTMLElement | null;
  mainHost: HTMLElement | null;
  alignX: number;
  siblings: RowSiblings;
  projects: Project[];
  pages: boolean;
  view: ViewTab | null;
  setView: (view: ViewTab | null) => void;
  onAttach: (pick?: (path: string) => void) => void;
  onOpenTerminal?: (mode: "tab" | "pane" | "toggle") => void;
  /// + and ⌘T: a new Atoms tab.
  onNewTab?: () => void;
  /// The Atoms tab the Board is shown in, leading the row as an Atom's chat
  /// tab leads its own: the view or channel's name and mark, and its close.
  lead: Pick<SiblingTab, "label" | "icon" | "active" | "close">;
  /// New tab has no Board tab to host its tools.
  bare?: boolean;
}) {
  const [canvasTab, setCanvasTab] = useState(false);
  const library = useCanvasLibrary(projects, active && view === "design");
  const addCanvas = () => { settleNewTab(BOARD_TOOL_ROW, view); setCanvasTab(true); setView("design"); };
  const showBrowser = (url?: string) => {
    settleNewTab(BOARD_TOOL_ROW, view);
    setPendingTab(BOARD_TOOL_ROW, true);
    setView("browser");
    if (url) void openInBrowser(BOARD_TOOL_ROW, url, true).catch(() => undefined);
  };
  const addPage = (deck: boolean) => async () => {
    const next = await newDocTab(BOARD_TOOL_ROW, deck, LOCAL, []);
    settleNewTab(BOARD_TOOL_ROW, view, next);
    setView(next);
  };
  const tools: NewTabAction[] = [
    ...(onOpenTerminal ? [{ tool: "terminal" as const, open: () => {
      settleNewTab(BOARD_TOOL_ROW, view);
      onOpenTerminal("tab");
    } }] : []),
    { tool: "browser", open: () => showBrowser() },
    ...(pages ? [{ tool: "page" as const, open: addPage(false) }, { tool: "slides" as const, open: addPage(true) }] : []),
    { tool: "design", open: addCanvas },
  ];

  useHotkey("terminal.toggle", () => onOpenTerminal?.("toggle"), { enabled: active && !!onOpenTerminal, page: true, platformOnly: true });

  let body: ReactNode = null;
  if (active && isNewTabView(view)) {
    body = <NewTab key={view} context="board" active cwd={null} tools={tools} openFile={noop} openUrl={showBrowser}
      close={() => { if (!closeActiveTab()) setView(null); }} />;
  } else if (active && view === "browser") {
    body = <Suspense fallback={null}><BrowserPane sessionId={BOARD_TOOL_ROW} active mode="full" /></Suspense>;
  } else if (active && view === "design") {
    body = <CanvasLibrary library={library} projects={projects} collapsed controlsOpen={false} visible
      onAttach={onAttach} onSidebarWidth={noop} />;
  }

  return <PageHotkeys.Provider value>
    {active && viewsHost && createPortal(
      <div className="flex min-w-0 flex-1 items-center gap-2 self-stretch">
        <ViewTabs active={active} sessionId={bare ? NEW_TAB_ROW : BOARD_TOOL_ROW} title={lead.label} chatIcon={lead.icon} closeChat={lead.close}
          label="Board tabs" tab={lead.active ? view ?? "chat" : null} onChange={(tab) => setView(tab === "chat" ? null : tab)}
          alignX={alignX} siblings={siblings} repoTabs={false} onNewTab={onNewTab}
          fullTools={canvasTab && !bare ? ["design"] : EMPTY} fullTerminals={[]} closeTerminal={noop}
          availableTools={bare ? EMPTY : TOOLS} openTool={(tool) => tool === "design" ? addCanvas() : showBrowser()}
          restoreTool={(tool) => { if (tool === "design") setCanvasTab(true); }}
          closeTool={(tool) => { if (tool === "design") setCanvasTab(false); }} />
        {showTitleTools && <div role="group" aria-label="Board tools" className="ml-auto flex shrink-0 items-center gap-0.5">
          {onOpenTerminal && <HeaderIconButton label="Terminal" shortcut="terminal.toggle" onClick={() => onOpenTerminal("pane")}>
            <NewTabToolIcon tool="terminal" />
          </HeaderIconButton>}
          <HeaderIconButton label="Browser" expanded={view === "browser"} onClick={() => showBrowser()}><NewTabToolIcon tool="browser" /></HeaderIconButton>
          <HeaderIconButton label="Canvas" expanded={view === "design"} onClick={addCanvas}><NewTabToolIcon tool="design" /></HeaderIconButton>
          {pages && <HeaderIconButton label="New Page" onClick={() => void addPage(false)().catch(console.error)}><NewTabToolIcon tool="page" /></HeaderIconButton>}
        </div>}
      </div>, viewsHost)}
    {mainHost && createPortal(<>
      {body}
      <DocTabBodies row={BOARD_TOOL_ROW} tab={view} visible={active && !bare} projects={projects} />
    </>, mainHost)}
  </PageHotkeys.Provider>;
}
