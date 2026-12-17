import WorkspaceBackdrop from "@/components/home/WorkspaceBackdrop";
import { createPortal } from "react-dom";
import { setBrowserSidebarRect } from "@/lib/browser";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";

import { DROP_ATTR } from "@/lib/dragSession";
import { cn } from "@/lib/utils";
import { EMPTY_VIEW } from "@/lib/groups";
import { RAIL_W } from "@/components/layout/Rail";

type AppShellProps = {
  /// The always-on navigation column at the window's left edge.
  rail: ReactNode;
  sidebar: ReactNode;
  sidebarMode?: "docked" | "hidden";
  /// A page that takes the whole sheet, sidebar included — Spaces, which has
  /// a sidebar of its own. Mounted whenever given; `pageOpen` says whether it
  /// is what shows.
  page?: ReactNode;
  pageOpen?: boolean;
  pageWithSidebar?: boolean;
  /// The sheet reaches up behind the header rather than starting under it —
  /// for pages with no tabs to sit in the strip. The header floats over the
  /// sheet's top, and the sheet's contents keep their place below it.
  tall?: boolean;
  header?: ReactNode;
  footer: ReactNode;
  /// Right-hand inspector, when open. Sits outside the chat column so the
  /// composer stays scoped to the conversation rather than spanning both.
  panel?: ReactNode;
  terminal?: ReactNode;
  /// Draws the panel between the sidebar and the chat column instead of at the
  /// window's right edge.
  panelLeft?: boolean;
  /// The panel is open. It stays mounted while shut, so its card has to be
  /// told rather than read off the element.
  panelOpen?: boolean;
  animatePanel?: boolean;
  /// Holds the composer in the middle of the available column and drops the
  /// transcript pane. The empty state has no transcript to anchor the composer
  /// against, so pinning it to the bottom leaves the one usable control as far
  /// from the eye as the window allows. `children` is not rendered in this state.
  centered?: boolean;
  /// Drawn under the composer in the centered state: the new-task home's
  /// cards. The pair is centered as one block, and scrolls where it runs past
  /// the window.
  home?: { open: boolean; cards: ReactNode };
  /// Drawn over the centered column — the drop zone, since a sidebar row let
  /// go on the empty state opens the session whole and the zone has to say so
  /// where the pointer is.
  overlay?: ReactNode;
  summary?: ReactNode;
  summaryOpen?: boolean;
  summaryKey?: string;
  summaryLayoutRef?: Ref<HTMLDivElement>;
  /// A full-height strip over the canvas's right margin instead of a card over the transcript.
  summaryDocked?: boolean;
  /// Floats over the column's lower right: the composer on a tab that is not
  /// Chat, where `footer` is empty.
  float?: ReactNode;
  children: ReactNode;
};

function ActivityPanel({ open, children }: { open: boolean; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const [present, setPresent] = useState(open);

  useLayoutEffect(() => {
    if (open) {
      setPresent(true);
      return;
    }
    // Keep the cards through the exit, then release their usage poll.
    let canceled = false;
    const transitions = panel.current?.getAnimations() ?? [];
    void Promise.allSettled(transitions.map((animation) => animation.finished)).then(() => {
      if (!canceled) setPresent(false);
    });
    return () => { canceled = true; };
  }, [open]);

  return (
    <div ref={panel} id="new-task-activity" className="new-task-activity" data-open={open} inert={!open}>
      <div className="min-h-0 overflow-clip">
        {(open || present) && <div className="pt-12">{children}</div>}
      </div>
    </div>
  );
}

/// Owns every bit of app geometry: the viewport lock, which panes scroll, and where
/// the composer sits. Panes below this get height from their parent and never set
/// their own margins, so there is one place to change the layout.
export default function AppShell({
  rail,
  sidebar,
  sidebarMode = "docked",
  page,
  pageOpen = false,
  pageWithSidebar = false,
  tall = false,
  header,
  footer,
  panel,
  terminal,
  panelLeft = false,
  panelOpen = false,
  animatePanel = false,
  centered = false,
  home,
  overlay,
  summary,
  summaryOpen = true,
  summaryKey,
  summaryLayoutRef,
  summaryDocked = false,
  float,
  children,
}: AppShellProps) {
  const [previousLayout, setPreviousLayout] = useState({ sidebarMode, pageOpen });
  const [sidebarMotion, setSidebarMotion] = useState(false);
  if (previousLayout.sidebarMode !== sidebarMode || previousLayout.pageOpen !== pageOpen) {
    setPreviousLayout({ sidebarMode, pageOpen });
    // Spaces replaces the task sidebar; changing pages must not animate it or the tabs.
    setSidebarMotion(previousLayout.pageOpen === pageOpen);
  }
  const [motionReady, setMotionReady] = useState(false);
  useEffect(() => setMotionReady(true), []);
  useEffect(() => {
    if (!sidebarMotion) return;
    // A resize must follow the pointer immediately rather than easing after every frame.
    const timer = window.setTimeout(() => setSidebarMotion(false), 220);
    return () => window.clearTimeout(timer);
  }, [sidebarMode, pageOpen, sidebarMotion]);

  // A card of its own beside the sheet, with the frame showing between. Kept
  // mounted while shut, since the pane hides rather than unmounts.
  const card = panel && (
    <PanelCard left={panelLeft} tall={tall} className={!animatePanel && !panelOpen ? "hidden" : undefined}>
      {panel}
    </PanelCard>
  );
  const panelCard = animatePanel && panel ? (
    <div className="atom-panel-slide" data-open={panelOpen} data-left={panelLeft} inert={!panelOpen} aria-hidden={!panelOpen}>
      <div className="flex min-w-0 overflow-hidden">{card}</div>
    </div>
  ) : card;
  return (
    // The header spans the window and everything else sits under it, the way a
    // browser's tab strip sits over its pages.
    <div className="app-shell relative flex h-full w-full flex-col overflow-hidden" data-sidebar-motion={sidebarMotion && motionReady}>
      {/* The sheet can start behind the header or below it. */}
      <div className="absolute inset-x-0 top-0 z-30">{header}</div>
      {/* Not `overflow-hidden`: the sheet's ring and shadow sit just outside it,
          and the top edge would be cut away. The window clips already. */}
      <div className="flex min-h-0 flex-1">
        {/* On the titlebar's own fill, so header and rail are one frame and
            the sheet beside them is the only thing raised. */}
        <div className="flex shrink-0 bg-surface-frame pt-(--titlebar-h)">
          {rail}
        </div>
        {/* The frame runs on round the sheet's foot and right side too, as
            strips of the same fill: the sheet is glass, so a fill behind it
            would darken it as well. */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className={cn("shrink-0 bg-surface-frame", tall ? "h-2" : "h-(--titlebar-h)")} />
          <div className="flex min-h-0 min-w-0 flex-1">
            {panelLeft && panelCard}
            <Sheet className="flex-1" tall={tall}>
        {page && <div className={cn("flex min-w-0 flex-1", !pageOpen && "hidden")}>{page}</div>}
        {/* Hidden rather than unmounted under a page, for the settings page's
            reason: transcripts, scroll pins and drafts wait here, and
            `display: none` is what takes the browser's native view down. */}
        <div className={cn("flex min-w-0", pageWithSidebar ? "order-first flex-none" : pageOpen ? "hidden" : "flex-1")}>
        <SlidingSidebar open={sidebarMode === "docked"} ready={motionReady}>
          {(sidebarMode === "docked" || sidebarMotion) && <SidebarFrame>{sidebar}</SidebarFrame>}
        </SlidingSidebar>
        {/* `min-w-0` is load-bearing: without it a wide code block in the transcript
          sets the flex item's floor and pushes the sidebar off-screen. */}
        <div className={cn("content-backdrop flex min-w-0 flex-1 flex-col", pageWithSidebar && "hidden")}>
          {centered ? (
            // Auto margins center the composer when it fits and collapse when
            // it does not, keeping the top reachable in a short window.
            <div
              className="relative isolate flex min-h-0 flex-1 flex-col items-center overflow-y-auto"
              {...{ [DROP_ATTR]: EMPTY_VIEW }}
            >
              {home && <WorkspaceBackdrop />}
              <div className="my-auto w-full shrink-0 py-8">
                {footer}
                {home && <ActivityPanel open={home.open}>{home.cards}</ActivityPanel>}
              </div>
              {overlay}
            </div>
          ) : (
            <div className="relative flex min-h-0 flex-1">
              <div className="conversation-column flex min-w-0 flex-1 flex-col">
                {/* `flex flex-col` so the view tabs' bodies, which size themselves
                  with `flex-1` the way the right panel's do, have a column to
                  grow in. */}
                <div ref={summaryLayoutRef} className="conversation-layout relative min-h-0 flex-1 overflow-hidden">
                  <div className="conversation-content">
                    <div className="conversation-main flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{children}</div>
                    {summary && !summaryDocked && <aside key={summaryKey} className="conversation-summary" data-state={summaryOpen ? "open" : "closed"}
                      aria-label="Conversation summary" aria-hidden={!summaryOpen} inert={!summaryOpen}>{summary}</aside>}
                  </div>
                  {float}
                </div>
                <div className="conversation-footer shrink-0">{footer}</div>
              </div>
              {summary && summaryDocked && <aside key={summaryKey} className="conversation-rail" data-state={summaryOpen ? "open" : "closed"}
                aria-label="Conversation summary" aria-hidden={!summaryOpen} inert={!summaryOpen}>
                {/* Stands where the panel would, as the sidebar's strip mirrored: same fill, a hairline toward the chat. */}
                <div className="conversation-rail-body border-l border-hairline bg-surface-frame/50">{summary}</div>
              </aside>}
            </div>
          )}
        </div>
        </div>
            </Sheet>
            {!panelLeft && panelCard}
            {terminal}
          </div>
          <div className="h-2 shrink-0 bg-surface-frame" />
        </div>
        <div className="w-2 shrink-0 bg-surface-frame" />
      </div>

    </div>
  );
}

/// Keeps the body mounted through an exit so a reversal continues from its current position.
export function SlidingSidebar({
  open,
  ready,
  children,
}: { open: boolean; ready: boolean; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(240);
  useLayoutEffect(() => {
    const node = body.current;
    if (!node) return;
    const measure = () => {
      const nextWidth = node.getBoundingClientRect().width;
      // A hidden page reports zero; keep the last width until it can be measured again.
      if (nextWidth > 0) setWidth(nextWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open]);

  return (
    <div
      className="sidebar-docked"
      style={{ "--sidebar-width": `${width}px` } as CSSProperties}
      data-open={open}
      data-ready={ready}
      aria-hidden={!open}
      inert={!open}
    >
      <div ref={body} className="sidebar-slide-body">{children}</div>
    </div>
  );
}

/// Light rows were tuned on the bare page and sit on a darker fill here, so
/// the same veil read as half the mark it was; keycaps likewise.
export const SIDEBAR_TOKENS = cn(
  "not-dark:[--sidebar-accent:color-mix(in_oklab,var(--foreground)_15%,transparent)]",
  "not-dark:[&_[data-slot=kbd]]:bg-foreground/13",
);

const floatingSidebarClass = cn("absolute bottom-2.5 z-40 flex overflow-hidden rounded-[8px] border border-edge-surface bg-background shadow-(--shadow-surface)", SIDEBAR_TOKENS);
const floatingSidebarPosition = { left: RAIL_W + 2, top: "calc(var(--titlebar-h) + 0.125rem)" };

/// Portalling outside the page keeps its navigation available above either window shell.
export function FloatingSidebar({ children, open = true, onHover }: { children: ReactNode; open?: boolean; onHover: (over: boolean) => void }) {
  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const node = card.current!;
    const measure = () => setBrowserSidebarRect(node.getBoundingClientRect());
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => { observer.disconnect(); setBrowserSidebarRect(null); };
  }, [open]);
  return createPortal(
    <div ref={card} className={cn(floatingSidebarClass, "sidebar-floating")} data-open={open} inert={!open} aria-hidden={!open}
      style={floatingSidebarPosition} onPointerEnter={() => onHover(true)} onPointerLeave={() => onHover(false)}>
      {children}
    </div>, document.body,
  );
}

export function SidebarFrame({ children, onPeekHover }: { children: ReactNode; onPeekHover?: (over: boolean) => void }) {
  if (onPeekHover) return <FloatingSidebar onHover={onPeekHover}>{children}</FloatingSidebar>;
  return <div className={cn("flex h-full shrink-0 border-r border-hairline bg-surface-frame/50", SIDEBAR_TOKENS)}>{children}</div>;
}

export function PanelCard({
  children,
  className,
  left = false,
  tall,
  resizeHandle,
}: {
  children: ReactNode;
  className?: string;
  left?: boolean;
  tall?: boolean;
  resizeHandle?: ReactNode;
}) {
  return (
    <div className={cn("flex shrink-0", left && "flex-row-reverse", className)}>
      <div className="w-1.5 shrink-0 bg-surface-frame" />
      <div className="relative flex min-w-0">
        {resizeHandle}
        <Sheet tall={tall}>{children}</Sheet>
      </div>
    </div>
  );
}

/// A raised card on the frame: an 8px-round ring and shadow, its contents
/// clipped to that radius, and the frame's fill bending round each corner.
///
/// Both halves of the corner are needed. The clip is what rounds an opaque
/// child — a page-coloured URL row drew square corners straight through a
/// scrim alone, since 7% of black over a dark row is nothing. The scrim is what
/// paints the corner's outside: the clip leaves bare glass there, lighter than
/// the frame around it, and nothing can make glass darker but a fill.
function Sheet({
  className,
  tall = false,
  children,
}: {
  className?: string;
  /// Reaching up behind the header: its contents start below it all the same.
  tall?: boolean;
  children: ReactNode;
}) {
  const corner = "pointer-events-none absolute z-20 size-2";
  return (
    <div className={cn("relative flex min-h-0 min-w-0", className)}>
      {/* Its own box over the panes rather than a shadow on them, which would
          clip at their edge. Inert, so every click passes through. */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 z-20 rounded-[8px] shadow-(--shadow-sheet)"
      />
      <span aria-hidden className={cn(corner, "top-0 left-0 bg-[radial-gradient(circle_at_100%_100%,transparent_8px,var(--surface-frame)_8.5px)]")} />
      <span aria-hidden className={cn(corner, "top-0 right-0 bg-[radial-gradient(circle_at_0%_100%,transparent_8px,var(--surface-frame)_8.5px)]")} />
      <span aria-hidden className={cn(corner, "bottom-0 left-0 bg-[radial-gradient(circle_at_100%_0%,transparent_8px,var(--surface-frame)_8.5px)]")} />
      <span aria-hidden className={cn(corner, "right-0 bottom-0 bg-[radial-gradient(circle_at_0%_0%,transparent_8px,var(--surface-frame)_8.5px)]")} />
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-[8px] bg-(--surface-sheet)",
          tall && "pt-[calc(var(--titlebar-h)-0.5rem)]",
        )}
      >
        {children}
      </div>
    </div>
  );
}
