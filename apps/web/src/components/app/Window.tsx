import type { ReactNode } from "react";
import { ArrowLeft, ArrowRight, CircleDot, UserRound } from "lucide-react";

import type { Workspace } from "./WorkspaceSwitch";
import { SIDEBAR_WIDTH } from "./Sidebar";
import { AtomAvatar } from "../atoms/AtomAvatar";
import { FilesGlyph, HomeGlyph, PenNibGlyph, TimerGlyph } from "./glyphs";

export type RailPlace = "home" | "atoms" | "spaces" | "automations" | "design" | "issues";

const RAIL_LABELS: Record<RailPlace, string> = {
  home: "Home", atoms: "Atoms", spaces: "Spaces", automations: "Automations", design: "Design", issues: "Issues",
};

const railGlyphs = {
  atoms: <AtomAvatar look="carbon" tint="blue" size={24} decorative />,
  spaces: <FilesGlyph />,
  automations: <TimerGlyph />,
  issues: <CircleDot className="size-4.5" />,
};

export const previewViews =["Home", "Spaces", "Design", "Issues"] as const;
export type PreviewView = (typeof previewViews)[number];
export type PreviewNavigation = { view: PreviewView; onPick: (view: PreviewView) => void };

/// Keeps the website preview on the desktop's rail, inset sidebar and sheet geometry.
export default function Window({
  sidebar,
  tabs,
  headerEnd,
  main,
  crew,
  panel,
  panelBar,
  panelWidth = 350,
  sidebarWidth = SIDEBAR_WIDTH,
  interactive = false,
  workspace = "Coding",
  canvasNavigation = false,
  previewNavigation,
  onWorkspaceChange,
  place,
  onNavigate,
  sidebarOpen = true,
  onToggleSidebar,
  onHome,
  onBack,
  onForward,
  contentClassName,
  className,
}: {
  sidebar: ReactNode;
  /// The tab strip, lined up with the sheet's left edge.
  tabs?: ReactNode;
  /// The strip's far end: the session's tools and the summary toggle.
  headerEnd?: ReactNode;
  main: ReactNode;
  /// The crew runs the full height beside the transcript *and* the composer,
  /// inside the chat's sheet. No border between the two: the crew's own
  /// ramped edge is the seam.
  crew?: ReactNode;
  panel?: ReactNode;
  /// The panel's own tab strip, in the titlebar over its sheet.
  panelBar?: ReactNode;
  /// The panel sheet's width, which its strip above matches.
  panelWidth?: number;
  sidebarWidth?: number;
  interactive?: boolean;
  workspace?: Workspace;
  canvasNavigation?: boolean;
  previewNavigation?: PreviewNavigation;
  /// The rail's Home and Design doors move between the two workspaces.
  onWorkspaceChange?: (workspace: Workspace) => void;
  /// The rail door lit, where it is not Home or Design.
  place?: RailPlace;
  /// Makes every rail door a button; Home still takes `onHome` first.
  onNavigate?: (place: RailPlace) => void;
  sidebarOpen?: boolean;
  onToggleSidebar?: () => void;
  onHome?: () => void;
  onBack?: () => void;
  onForward?: () => void;
  contentClassName?: string;
  className?: string;
}) {
  const design = canvasNavigation || workspace === "Design";
  const lit: RailPlace = place ?? (design ? "design" : "home");
  return (
    <div
      aria-hidden={!interactive}
      data-app-window
      className={cx(
        "app-frame relative flex flex-col overflow-hidden rounded-xl border border-border text-foreground shadow-window select-none",
        className,
      )}
    >
      <header className="flex h-(--titlebar-h) shrink-0 items-center pr-2">
        <div className="flex shrink-0 items-center" style={{ width: sidebarOpen ? sidebarWidth + 52 : canvasNavigation ? undefined : 248 }}>
          <TrafficLights className="w-[84px] shrink-0 pl-[19px]" />
          <ChromeControl label="Go back" onClick={onBack} disabled={!onBack}>
            <ArrowLeft className="size-4" />
          </ChromeControl>
          <ChromeControl label="Go forward" onClick={onForward} disabled={!onForward}>
            <ArrowRight className="size-4" />
          </ChromeControl>
          <ChromeControl label="Toggle sidebar" onClick={onToggleSidebar} pressed={sidebarOpen} className={sidebarOpen ? "bg-sidebar-accent/60 text-foreground" : undefined}>
            <PanelLeftIcon className="size-4.5" />
          </ChromeControl>
        </div>
        {/* Starts 10px early and pads back, so the lit tab's left flare has
            room inside the clip. */}
        <div data-tab-strip className="-ml-2.5 flex min-w-0 flex-1 items-center gap-0.5 self-stretch overflow-hidden pl-5">
          {tabs}
        </div>
        {headerEnd && <div className="flex shrink-0 items-center gap-1 pr-1 pl-3">{headerEnd}</div>}
        {panel && panelBar && (
          <div data-tab-strip className="flex shrink-0 items-center gap-0.5 self-stretch overflow-hidden pl-3" style={{ width: panelWidth + 6 }}>
            {panelBar}
          </div>
        )}
      </header>

      <div className="flex min-h-0 flex-1 pr-2 pb-2">
        <nav aria-label="App preview navigation" className="flex w-[52px] shrink-0 flex-col items-center gap-1 pt-1">
          {previewNavigation ? previewViews.map((view) => (
            <ChromeControl key={view} label={view} current={view === previewNavigation.view} onClick={() => previewNavigation.onPick(view)} className={cx("size-9", view === previewNavigation.view && "bg-sidebar-accent text-foreground")}>
              {previewIcons[view]}
            </ChromeControl>
          )) : <>
            <ChromeControl label="Home" current={lit === "home"} onClick={onHome ?? (onNavigate ? () => onNavigate("home") : design ? () => onWorkspaceChange?.("Coding") : undefined)} className={cx("size-9", lit === "home" && "bg-sidebar-accent text-foreground")}>
              <HomeGlyph />
            </ChromeControl>
            {(["atoms", "spaces", "automations"] as const).map((door) => onNavigate ? (
              <ChromeControl key={door} label={RAIL_LABELS[door]} current={lit === door} onClick={() => onNavigate(door)} className={cx("size-9", lit === door && "bg-sidebar-accent text-foreground")}>
                {railGlyphs[door]}
              </ChromeControl>
            ) : <RailMark key={door} label={RAIL_LABELS[door]}>{railGlyphs[door]}</RailMark>)}
            <ChromeControl label="Design" current={lit === "design"} onClick={lit === "design" ? undefined : () => onNavigate ? onNavigate("design") : onWorkspaceChange?.("Design")} className={cx("size-9", lit === "design" && "bg-sidebar-accent text-foreground")}>
              <PenNibGlyph />
            </ChromeControl>
            {onNavigate ? (
              <ChromeControl label="Issues" current={lit === "issues"} onClick={() => onNavigate("issues")} className={cx("size-9", lit === "issues" && "bg-sidebar-accent text-foreground")}>
                {railGlyphs.issues}
              </ChromeControl>
            ) : <RailMark label="Issues">{railGlyphs.issues}</RailMark>}
          </>}
          <div className="flex-1" />
          <span role="img" aria-label="Subscription usage" className="grid size-9 place-items-center text-muted-foreground">
            <svg viewBox="0 0 24 24" className="size-4.5 shrink-0" fill="none" aria-hidden>
              <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" strokeDasharray="2.2 2.4" opacity="0.55" />
              <circle cx="12" cy="12" r="8.5" pathLength="100" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeDasharray="100" strokeDashoffset="70" transform="rotate(-90 12 12)" />
            </svg>
          </span>
          <span role="img" aria-label="Profile" className="grid size-9 place-items-center">
            <span className="grid size-6 place-items-center rounded-full bg-muted text-muted-foreground"><UserRound className="size-3.5" /></span>
          </span>
        </nav>
        <div className="flex min-w-0 flex-1 gap-1.5">
          <Sheet className="flex-1">
            {sidebarOpen && <div className="flex shrink-0 border-r border-hairline bg-surface-frame/50">{sidebar}</div>}
            <div className={cx("flex min-w-0 flex-1 flex-col", contentClassName)}>{main}</div>
            {crew}
          </Sheet>
          {panel && <Sheet className="shrink-0">{panel}</Sheet>}
        </div>
      </div>
    </div>
  );
}

const previewIcons: Record<PreviewView, ReactNode> = {
  Home: <HomeGlyph />,
  Spaces: <FilesGlyph />,
  Design: <CanvasNavigationIcon name="design" className="size-4.5" />,
  Issues: <CircleDot className="size-4.5" aria-hidden />,
};

/// A rail door the preview does not open: the glyph and its tooltip, no button.
function RailMark({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span role="img" aria-label={label} className="group/rail relative grid size-9 place-items-center text-muted-foreground">
      {children}
      <span role="tooltip" className="pointer-events-none absolute top-1/2 left-full z-50 ml-1 hidden -translate-y-1/2 whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-ui text-foreground shadow-lg group-hover/rail:block">{label}</span>
    </span>
  );
}

export function CanvasNavigationIcon({ name, className }: { name: "design" | "canvas"; className?: string }) {
  return (
    <svg viewBox="0 0 18 18" aria-hidden className={className}>
      <use href={`/design-proposals/carbon-for-designers/canvas-navigation.svg#${name}`} />
    </svg>
  );
}

/// Gives working preview controls a keyboard label and a real tooltip.
function ChromeControl({ label, children, onClick, disabled, pressed, current, className }: {
  label: string;
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  pressed?: boolean;
  current?: boolean;
  className?: string;
}) {
  return (
    <span className="group/control relative flex shrink-0">
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        aria-current={current ? "page" : undefined}
        disabled={disabled}
        onClick={onClick}
        className={cx("grid size-7 place-items-center rounded-lg text-muted-foreground hover:bg-sidebar-accent/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-30 disabled:hover:bg-transparent", className)}
      >
        {children}
      </button>
      <span role="tooltip" className="pointer-events-none absolute top-full left-0 z-50 mt-1 hidden whitespace-nowrap rounded-md border border-border bg-popover px-2 py-1 text-ui text-foreground shadow-lg group-hover/control:block group-focus-within/control:block">{label}</span>
    </span>
  );
}

/// A raised card on the frame: an 8px corner, a hairline ring, its contents
/// clipped to that radius.
function Sheet({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cx(
        "app-sheet relative flex min-h-0 min-w-0 overflow-hidden rounded-[8px] shadow-[0_0_0_1px_var(--color-hairline)]",
        className,
      )}
    >
      {children}
    </div>
  );
}

/// The three macOS window controls, which float over the app's own header under
/// `titleBarStyle: Overlay`.
export function TrafficLights({ className }: { className?: string }) {
  return (
    <div className={cx("flex items-center gap-2", className)}>
      {["#ff5f57", "#febc2e", "#28c840"].map((fill) => (
        <span key={fill} className="size-3 rounded-full" style={{ backgroundColor: fill }} />
      ))}
    </div>
  );
}

/// A rounded rectangle with its left column filled — the sidebar toggle, drawn
/// after VS Code's. The fill is a plain rect clipped to the rounded outline, so
/// its corners follow the border's arc instead of squaring off.
export function PanelLeftIcon({
  className,
  mirrored = false,
}: {
  className?: string;
  /// The right panel's toggle is the same glyph flipped.
  mirrored?: boolean;
}) {
  const id = mirrored ? "carbon-panel-right" : "carbon-panel-left";
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={1.5}
      stroke="currentColor"
      aria-hidden
      className={cx(className, mirrored && "-scale-x-100")}
    >
      <clipPath id={id}>
        <rect x="3" y="5" width="18" height="14" rx="2.5" />
      </clipPath>
      <rect
        x="3"
        y="5"
        width="6.5"
        height="14"
        fill="currentColor"
        stroke="none"
        clipPath={`url(#${id})`}
      />
      <rect x="3" y="5" width="18" height="14" rx="2.5" />
    </svg>
  );
}

/// Class joiner. The app's `cn` folds conflicting Tailwind classes; nothing
/// here overrides a copied class, so plain concatenation is the whole job.
export function cx(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}
