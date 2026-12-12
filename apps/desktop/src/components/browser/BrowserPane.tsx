import { LogicalPosition } from "@tauri-apps/api/dpi";
import { Menu, type MenuOptions } from "@tauri-apps/api/menu";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Copy,
  Globe,
  MoreHorizontal,
  RotateCcw,
  RotateCw,
  Share2,
  SquareDashedMousePointer,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";

import BrowserDownloads, { BrowserDownloadNotice } from "@/components/browser/BrowserDownloads";
import Favicon, { hostOf } from "@/components/browser/Favicon";
import RecordingNotice from "@/components/browser/RecordingNotice";
import Spinner from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useCopied } from "@/hooks/useCopied";
import {
  claimPresenter,
  releaseAfterPaint,
  downloadChromium,
  listLocalServers,
  navigate,
  normalizeUrl,
  openDevTools,
  openInBrowser,
  openServer,
  shareReady,
  shareServer,
  stopShare,
  trackBrowserOpen,
  annotate,
  removeCustomDevice,
  saveCustomDevice,
  setUrlDraft,
  useOpeningUrl,
  useBlankTabs,
  setResponsive,
  useOpenError,
  useResponsive,
  setViewport,
  snapshotPainted,
  browserHistory,
  setSuggesting,
  useBrowserSnapshot,
  useBrowserTabs,
  useChromium,
  useCustomDevices,
  usePendingTab,
  useUrlDraft,
  useAnnotating,
  useRecordedSince,
  useViewport,
  VIEWPORT_PRESETS,
  tint,
  type Snapshot as BrowserSnapshot,
  type BrowserTab,
  type Device,
  type LocalServer,
  type Viewport,
} from "@/lib/browser";
import { chromiumBusy, chromiumPercent, describeChromium } from "@/lib/chromium";
import { bareUrl, matchHistory, type BrowserVisit } from "@/lib/history";
import { useWindowFocused } from "@/lib/focus";
import { serverName, useServers } from "@/lib/servers";
import { LOCAL, serverOfSession } from "@/lib/transport";
import { zoomLevel } from "@/lib/zoom";
import { cn } from "@/lib/utils";
import type { ChromiumStatus } from "@/types/events";

/// The toolbar sits on the card surface, a step off the ghost hover fill at
/// best, so a hovered button there was invisible. A wash of the foreground
/// instead.
const TOOL_BTN = "hover:bg-foreground/10 aria-expanded:bg-foreground/10";

/// A raised round fill on the URL row: the navigation group, Ask, the address
/// and the buttons at the end all share it, so the row reads as one set.
const GROUP = "flex h-8 items-center rounded-full bg-foreground/7";
const END_BUTTON = cn(GROUP, "shrink-0 hover:bg-foreground/12 @max-[360px]:size-6");

/// An icon button inside a group, round like the group it sits in.
const ROUND_BTN = cn(TOOL_BTN, "rounded-full");

/// Every tooltip here opens upward. Below the toolbar is the page, a native
/// view nothing in the DOM can draw over, so a tooltip dropped there is a
/// tooltip nobody sees.
const TIP_SIDE = "top" as const;

/// How many of the session's visited pages the empty state lists.
const RECENT = 8;

/// The session's visited pages, read each time `when` turns true. Keyed on
/// the session, so a switch never shows the last session's list for a frame.
function useHistory(sessionId: string, when: boolean): BrowserVisit[] {
  const [read, setRead] = useState<{ sessionId: string; visits: BrowserVisit[] } | null>(null);
  useEffect(() => {
    if (!when) return;
    let live = true;
    void browserHistory(sessionId).then((visits) => live && setRead({ sessionId, visits }));
    return () => {
      live = false;
    };
  }, [sessionId, when]);
  return read?.sessionId === sessionId ? read.visits : [];
}

/// The session's browser: tab strip, URL bar, navigation, and the page.
///
/// Two mounts of one component. The right panel's Browser tab is where it
/// lives; the main column's is the full view, reached by the expand button,
/// and while that is open the panel says so instead of drawing a second copy.
///
/// The page is a native view Chromium draws into the window above the
/// webview; nothing here renders it. The stage below reports its rect and
/// Rust moves the view onto it. The full view outranks the panel, so should
/// both ever be on screen the page lands in the full view.
export default function BrowserPane({
  sessionId,
  active,
  mode,
  fullOpen = false,
  onExpand,
  onCollapse,
}: {
  sessionId: string;
  active: boolean;
  mode: "panel" | "full";
  /// The full view is showing, so the panel mount stands aside.
  fullOpen?: boolean;
  onExpand?: () => void;
  onCollapse?: () => void;
}) {
  const tabs = useBrowserTabs(sessionId) ?? [];
  const pending = usePendingTab(sessionId);
  const current = pending ? null : (tabs.find((t) => t.active) ?? null);
  const viewport = useViewport(sessionId);
  // Responsive with no size typed is a flag; with one, it is a viewport.
  const responsive = useResponsive(sessionId) || viewport?.preset === "responsive";
  const snapshot = useBrowserSnapshot(sessionId);
  const recordedSince = useRecordedSince(sessionId, current?.id);
  const key = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const standingAside = mode === "panel" && fullOpen;
  // The empty state stands in for the page: nothing open, or a new tab
  // waiting for its first URL.
  const empty = !current;

  useEffect(() => {
    const stage = stageRef.current;
    if (!active || standingAside || !stage || empty) {
      releaseAfterPaint(key);
      return;
    }
    const priority = mode === "full" ? 2 : 1;
    // The device frame is the page when one is set; the native view cannot
    // be clipped by the DOM, so the frame is sized to fit the stage below.
    const report = () => {
      const target = frameRef.current ?? stage;
      claimPresenter(key, { priority, sessionId, rect: target.getBoundingClientRect() });
    };
    report();
    const observer = new ResizeObserver(report);
    // A resize alone misses a move: a left panel slides without changing
    // size when the sidebar beside it collapses or is dragged. Whatever
    // moves the stage resizes one of its ancestors' siblings, so watch those.
    for (let el: Element | null = stage; el && el !== document.body; el = el.parentElement) {
      for (const sibling of el.parentElement?.children ?? []) observer.observe(sibling);
    }
    if (frameRef.current) observer.observe(frameRef.current);
    window.addEventListener("resize", report);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", report);
      releaseAfterPaint(key);
    };
  }, [sessionId, key, active, mode, standingAside, empty, viewport]);

  // The page's size in responsive mode, which is what Save keeps. In page
  // pixels: the view is placed in window points, so the app's own zoom
  // scales what the page lays out at.
  const [room, setRoom] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const read = () =>
      setRoom({
        width: Math.round(stage.clientWidth * zoomLevel()),
        height: Math.round(stage.clientHeight * zoomLevel()),
      });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [standingAside]);

  if (standingAside) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-ui text-muted-foreground">
        <span>Open in the full view.</span>
        {onCollapse && (
          <Button variant="outline" size="sm" onClick={onCollapse}>
            Bring it back here
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Chrome
        sessionId={sessionId}
        current={current}
        mode={mode}
        onExpand={onExpand}
        onCollapse={onCollapse}
      />
      {!empty &&
        (responsive ? (
          <SaveSizeBar key={sessionId} sessionId={sessionId} size={viewport ?? room} />
        ) : (
          // Keyed on session and device, so a delete question never carries to
          // another; the pane stays mounted across session switches.
          viewport && <SizeBar key={`${sessionId}:${viewport.preset}`}sessionId={sessionId} viewport={viewport} />
        ))}
      <div
        ref={stageRef}
        className={cn(
          // Bare, so the frame between the page hiding and the next view
          // showing is the sheet the next view sits on, not a flash of the
          // page colour under it.
          "relative min-h-0 flex-1",
          viewport && !empty && "flex items-start justify-center overflow-hidden bg-surface-raised p-3",
        )}
      >
        {empty ? (
          <EmptyState sessionId={sessionId} active={active} />
        ) : viewport ? (
          // Clamped to the stage on both axes rather than scrolled or scaled:
          // the page is a native view the DOM can neither clip nor shrink,
          // and Chromium would not paint reliably under either (#332).
          <div
            ref={frameRef}
            className="relative shrink-0 rounded-sm shadow-[0_0_0_1px_var(--border)]"
            style={{
              // Device sizes are page pixels, which is what the native view is
              // placed in; the app's own zoom would scale them a second time.
              width: `min(${viewport.width / zoomLevel()}px, 100%)`,
              height: `min(${viewport.height / zoomLevel()}px, 100%)`,
            }}
          >
            <Snapshot of={snapshot} />
          </div>
        ) : (
          <Snapshot of={snapshot} />
        )}
        {recordedSince !== null && <RecordingNotice since={recordedSince} />}
      </div>
    </div>
  );
}

/// Stands in for the native view while a modal has it hidden, and while a
/// shot is under way. Fills the same rect the view did, so the capture
/// lands with no scaling — bar a recorded tab's, taken at the recording's
/// size, which is fitted rather than stretched.
///
/// **A shot draws this and nothing else.** A scrim and a camera sat over it
/// for a while, and they were the only thing anybody could see: the still
/// is the page, pixel for pixel, so freezing it is invisible by
/// construction and anything drawn on top is a flash where there was none.
/// A screenshot is not an event the reader has to be told about — they
/// asked for it, and the file lands in the transcript.
function Snapshot({ of }: { of: BrowserSnapshot | null }) {
  if (!of?.url) return null;
  return (
    <img
      src={of.url}
      alt=""
      className="absolute inset-0 h-full w-full object-contain object-top"
      onLoad={(e) => {
        void e.currentTarget
          .decode()
          .catch(() => undefined)
          .then(() => snapshotPainted(of));
      }}
    />
  );
}

/// A browser's load line along the toolbar's bottom edge. Chromium reports
/// loading and not how far along it is, so the bar crawls toward 90% and
/// snaps to the end when the load stops. Transitions rather than keyframes,
/// since the finish has to start from wherever the crawl had got to.
function LoadBar({ loading }: { loading: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = ref.current;
    if (!bar) return;
    if (loading) {
      bar.style.transition = "none";
      bar.style.opacity = "1";
      bar.style.transform = "scaleX(0)";
      // Commits the reset, or the crawl starts from where the last load ended.
      void bar.offsetWidth;
      bar.style.transition = "transform 10s cubic-bezier(0.1, 0.7, 0.2, 1)";
      bar.style.transform = "scaleX(0.9)";
    } else {
      bar.style.transition = "transform 200ms ease-out, opacity 300ms ease 200ms";
      bar.style.transform = "scaleX(1)";
      bar.style.opacity = "0";
    }
  }, [loading]);
  return (
    <div
      ref={ref}
      aria-hidden
      className="pointer-events-none absolute inset-x-0 -bottom-px h-0.5 origin-left bg-linear-to-r from-[#a8dde3] to-[#4f8fc6] opacity-0"
    />
  );
}

/// Tab strip and URL bar, coloured the way Chrome does it: the strip takes
/// the panel's own surface, the active tab and toolbar share the card, and
/// the URL field is cut into it, so which tab the bar belongs to is read
/// from colour alone. Palette rungs, never `--muted` or `--surface-well`:
/// those are washes with no hue, and in light mode they drew a grey bar
/// across a tinted page. The field's rung differs by mode because the ramp
/// does: `--surface-raised` is a clear step below the card in light and
/// all but the same colour in dark, where `--background` is the step.
function Chrome({
  sessionId,
  current,
  mode,
  onExpand,
  onCollapse,
}: {
  sessionId: string;
  current: BrowserTab | null;
  mode: "panel" | "full";
  onExpand?: () => void;
  onCollapse?: () => void;
}) {
  const openError = useOpenError(sessionId);
  const inputRef = useRef<HTMLInputElement>(null);
  const annotating = useAnnotating(sessionId);
  const opening = useOpeningUrl(sessionId);
  const url = current?.url ?? opening ?? "";
  const loading = current ? current.loading : opening !== null;
  const blanks = useBlankTabs(sessionId);
  const draftKey = `${sessionId}:${blanks.active !== null ? `blank:${blanks.active}` : `page:${current?.id}`}`;
  // Per tab, as a browser's are: each new tab keeps what was typed into it.
  const draft = useUrlDraft(draftKey);
  const setDraft = (value: string | null) => setUrlDraft(draftKey, value);

  // A new tab is for typing into.
  useEffect(() => {
    if (blanks.active !== null) inputRef.current?.focus();
  }, [blanks.active]);

  // The pages this session visited, matched against what is typed. Read on
  // focus, so a page opened since is in the list next time.
  const [focused, setFocused] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [dismissed, setDismissed] = useState(false);
  const history = useHistory(sessionId, focused);
  const matches = draft === null ? [] : matchHistory(history, draft);
  const suggesting = focused && !dismissed && matches.length > 0;
  // After the render that swaps the host for the whole address: selected in
  // `onFocus`, the selection covered the host and went with it.
  useLayoutEffect(() => {
    if (focused) inputRef.current?.select();
  }, [focused]);
  const picked = suggesting && highlight >= 0 ? matches[highlight] : undefined;
  const listId = useId();
  useEffect(() => {
    setSuggesting(suggesting);
    return () => setSuggesting(false);
  }, [suggesting]);

  const open = (raw: string, newTab: boolean) => {
    const target = normalizeUrl(raw);
    if (!target) return;
    void openInBrowser(sessionId, target, newTab, blanks.active)
      .then(() => trackBrowserOpen(target))
      .catch(() => undefined);
  };

  const swap = mode === "panel" ? onExpand : onCollapse;
  const rowTint = tint(current?.background);

  return (
    <div className="shrink-0">
      {/* The page's own colour where it has reported one, the way a browser
          tints its toolbar; bare with no page at all. Three zones, the address
          held in the middle by two equal sides, so it sits at the row's centre
          wherever the sides leave it room to. */}
      <div
        className={cn(
          // Ink at low opacity rather than `border-border`, which some themes
          // draw close to the background; under `tint` it flips with the page.
          // `text-foreground` re-resolves the ink here: inherited, `color` is
          // already computed from the page's tokens and `tint` cannot reach it.
          "@container relative flex h-11 items-center gap-2 border-b border-foreground/10 px-2 text-foreground",
          current && !rowTint && "bg-card",
        )}
        style={rowTint}
      >
        {/* Keyed, so a tab switch starts its own bar rather than finishing another's. */}
        <LoadBar key={current?.id ?? "new"} loading={loading} />
        <div className="flex flex-1 basis-0 items-center gap-1.5">
          <div className={cn(GROUP, "shrink-0 px-0.5")}>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={ROUND_BTN}
                  aria-label="Back"
                  disabled={!current?.canGoBack}
                  onClick={() => void navigate(sessionId, "back")}
                >
                  <ArrowLeft className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side={TIP_SIDE}>Back</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={ROUND_BTN}
                  aria-label="Forward"
                  disabled={!current?.canGoForward}
                  onClick={() => void navigate(sessionId, "forward")}
                >
                  <ArrowRight className="size-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side={TIP_SIDE}>Forward</TooltipContent>
            </Tooltip>
            <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-foreground/15" />
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className={ROUND_BTN}
                  aria-label={current?.loading ? "Stop" : "Reload"}
                  disabled={!current}
                  onClick={(e) =>
                    void navigate(
                      sessionId,
                      current?.loading ? "stop" : e.shiftKey ? "hard_reload" : "reload",
                    )
                  }
                >
                  {current?.loading ? <X className="size-3.5" /> : <RotateCw className="size-3.5" />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side={TIP_SIDE}>
                {current?.loading ? "Stop" : "Reload"}
              </TooltipContent>
            </Tooltip>
          </div>
          {/* Ask: what is annotated on the page lands in this session's composer on Send. */}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="Ask"
                aria-pressed={annotating}
                disabled={!current}
                className={cn(
                  GROUP,
                  "shrink-0 cursor-pointer appearance-none justify-center gap-1.5 border border-transparent px-3 text-sm font-medium outline-none select-none hover:bg-foreground/12 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 @max-md:w-8 @max-md:px-0",
                  annotating && "bg-primary/15 text-primary hover:bg-primary/20 hover:text-primary",
                )}
                onClick={() => void annotate(sessionId, !annotating)}
              >
                <SquareDashedMousePointer className="pointer-events-none size-4 shrink-0" />
                <span className="@max-md:hidden">Ask</span>
              </button>
            </TooltipTrigger>
            <TooltipContent side={TIP_SIDE}>
              {annotating ? "Stop annotating" : "Click or drag on the page to annotate it"}
            </TooltipContent>
          </Tooltip>
        </div>
        <form
          className="relative min-w-0 flex-[0_1_clamp(10rem,calc(100%_-_31rem),48rem)] @max-md:basis-[max(6rem,calc(100%_-_17.5rem))]"
          onSubmit={(e) => {
            e.preventDefault();
            open(picked?.url ?? draft ?? url, !current);
            setDraft(null);
            inputRef.current?.blur();
          }}
        >
          <input
            ref={inputRef}
            // At rest the pill names the host, the half a lookalike fakes;
            // focused it holds the whole address to edit.
            value={draft ?? (focused || !url ? url : hostOf(url))}
            placeholder="Search or enter a URL"
            aria-label="Address"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            role="combobox"
            aria-expanded={suggesting}
            aria-controls={listId}
            aria-autocomplete="list"
            onChange={(e) => {
              setDraft(e.target.value);
              setHighlight(-1);
              setDismissed(false);
            }}
            onKeyDown={(e) => {
              if (!suggesting) return;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                const step = e.key === "ArrowDown" ? 1 : -1;
                setHighlight((h) => Math.max(-1, Math.min(matches.length - 1, h + step)));
              } else if (e.key === "Escape") {
                e.preventDefault();
                setDismissed(true);
              }
            }}
            onFocus={() => setFocused(true)}
            // A page's field goes back to its address; a new tab keeps what
            // was typed into it until it is closed or opened.
            onBlur={() => {
              setFocused(false);
              setHighlight(-1);
              if (current) setDraft(null);
            }}
            className={cn(
              "h-8 w-full truncate rounded-full bg-foreground/7 px-4 text-ui outline-none transition-colors placeholder:text-muted-foreground @max-[360px]:px-2",
              // No hover wash: leaving the field downward lands on the native
              // page view, so the webview never hears the pointer go and
              // `:hover` sticks.
              focused ? "bg-foreground/10 text-left" : "text-center",
            )}
          />
          {suggesting && (
            <ul
              id={listId}
              role="listbox"
              className="absolute inset-x-0 top-full z-50 mt-1 overflow-hidden rounded-lg bg-popover p-1 text-ui text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl"
            >
              {matches.map((visit, i) => (
                <li
                  key={visit.url}
                  role="option"
                  aria-selected={i === highlight}
                  // Down, not click: a click lands after the field's blur has
                  // already put the address back and closed the list.
                  onMouseDown={(e) => {
                    e.preventDefault();
                    open(visit.url, !current);
                    setDraft(null);
                    inputRef.current?.blur();
                  }}
                  onMouseEnter={() => setHighlight(i)}
                  className={cn(
                    "flex cursor-default items-center gap-2 rounded-md px-2 py-1",
                    i === highlight && "bg-accent text-accent-foreground",
                  )}
                >
                  <Favicon tab={visit} />
                  <span className="shrink-0 truncate font-mono">{bareUrl(visit.url)}</span>
                  {visit.title && <span className="min-w-0 truncate text-muted-foreground">{visit.title}</span>}
                </li>
              ))}
            </ul>
          )}
        </form>
        <div className="flex flex-1 basis-0 items-center justify-end gap-1.5 @max-[360px]:gap-1">
          <MoreMenu
            sessionId={sessionId}
            url={url}
            hasPage={!!current}
            swap={swap && { label: mode === "panel" ? "Open full view" : "Back to the panel", run: swap }}
          />
          <BrowserDownloads className={END_BUTTON} />
        </div>
      </div>
      <BrowserDownloadNotice sessionId={sessionId} />
      {openError && (
        <p className={cn("px-3 pb-1.5 text-ui text-destructive", current && "bg-card")}>{openError}</p>
      )}
    </div>
  );
}

/// The `⋯` menu's items, as `Menu.new` takes them. `selected` is the device
/// preset in use, which carries the checkmark.
function moreMenuItems({
  sessionId,
  url,
  hasPage,
  selected,
  saved,
  swap,
}: {
  sessionId: string;
  url: string;
  hasPage: boolean;
  selected: string;
  saved: Device[];
  swap?: { label: string; run: () => void };
}): MenuOptions["items"] {
  const device = (id: string, text: string, pick: () => void) => ({
    text,
    checked: selected === id,
    enabled: hasPage,
    action: pick,
  });
  const apply = (d: Device) => setViewport(sessionId, { preset: d.id, width: d.width, height: d.height });
  return [
    {
      text: "Device size",
      enabled: hasPage,
      items: [
        device("default", "Default", () => setViewport(sessionId, null)),
        device("responsive", "Responsive", () => setResponsive(sessionId)),
        { item: "Separator" },
        ...VIEWPORT_PRESETS.map((d) => device(d.id, d.label, () => apply(d))),
        ...(saved.length > 0 ? [{ item: "Separator" as const }, { text: "Saved", enabled: false }] : []),
        ...saved.map((d) => device(d.id, d.label, () => apply(d))),
      ],
    },
    { item: "Separator" },
    {
      text: "Developer tools",
      accelerator: "Alt+CmdOrCtrl+I",
      enabled: hasPage,
      action: () => void openDevTools(sessionId),
    },
    {
      text: "Open in system browser",
      enabled: hasPage,
      action: () => void openUrl(url).catch(console.error),
    },
    ...(swap ? [{ item: "Separator" as const }, { text: swap.label, action: swap.run }] : []),
  ];
}

/// The toolbar's overflow: device size, developer tools, the system browser.
///
/// A native menu, for the reason device size was a native `<select>` before it
/// moved in here: an in-app menu lands on the page, a native view nothing in
/// the DOM draws over, so opening one swapped the page for a picture of it (a
/// flash) and a size picked behind that picture came back with the view at a
/// stale size. macOS draws its own menu above everything and touches neither.
function MoreMenu({
  sessionId,
  url,
  hasPage,
  swap,
}: {
  sessionId: string;
  url: string;
  hasPage: boolean;
  swap?: { label: string; run: () => void };
}) {
  const viewport = useViewport(sessionId);
  const responsive = useResponsive(sessionId);
  const saved = useCustomDevices();
  const [open, setOpen] = useState(false);

  const show = async (anchor: HTMLElement) => {
    const selected = viewport?.preset ?? (responsive ? "responsive" : "default");
    const menu = await Menu.new({ items: moreMenuItems({ sessionId, url, hasPage, selected, saved, swap }) });
    // Under the button from its left edge: the menu's width is not known
    // here, so its right edge cannot be lined up.
    const rect = anchor.getBoundingClientRect();
    const z = zoomLevel();
    setOpen(true);
    try {
      await menu.popup(new LogicalPosition(rect.left * z, (rect.bottom + 4) * z));
    } finally {
      setOpen(false);
      // Late, so an item's action still finds its channel after the close.
      setTimeout(() => void menu.close(), 1000);
    }
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn(END_BUTTON, open && "bg-foreground/12")}
          aria-label="More"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={(e) => void show(e.currentTarget).catch(console.error)}
        >
          <MoreHorizontal className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side={TIP_SIDE}>More</TooltipContent>
    </Tooltip>
  );
}

const BAR = "flex h-8 shrink-0 items-center gap-1.5 border-b border-border bg-card px-2 text-ui";

// Wide enough for four digits, with the native stepper off — it sat on the
// digits and stepped by one pixel.
const SIZE_INPUT =
  "h-6 w-16 rounded-md bg-surface-raised dark:bg-background px-2 font-mono text-ui tabular-nums outline-none focus:ring-1 focus:ring-ring [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none";

/// A typed size, clamped, or `fallback` where the field holds no number.
function clampSize(raw: string, fallback: number) {
  const n = Math.round(Number(raw));
  return n ? Math.max(200, Math.min(4000, n)) : fallback;
}

/// Responsive mode's bar: the page's size, editable, and Save to keep it as
/// a device under a name, or under the size itself. Untouched, the size is
/// the pane's own and follows it; typed into, the page lays out at that.
function SaveSizeBar({
  sessionId,
  size,
}: {
  sessionId: string;
  size: { width: number; height: number };
}) {
  const [width, setWidth] = useState(String(size.width));
  const [height, setHeight] = useState(String(size.height));
  const [name, setName] = useState("");
  // The pane resizing, or a typed size landing, moves the fields with it.
  useEffect(() => {
    setWidth(String(size.width));
    setHeight(String(size.height));
  }, [size.width, size.height]);

  const typed = () => ({
    width: clampSize(width, size.width),
    height: clampSize(height, size.height),
  });
  // On blur and Enter, not per keystroke: clamped per keystroke, the "1" of
  // "1200" became 200 before the rest could be typed.
  const commit = () => {
    const next = typed();
    setWidth(String(next.width));
    setHeight(String(next.height));
    if (next.width !== size.width || next.height !== size.height) {
      setViewport(sessionId, { preset: "responsive", ...next });
    }
  };
  const save = () => {
    const next = typed();
    const device = saveCustomDevice(name, next.width, next.height);
    setViewport(sessionId, { preset: device.id, ...next });
    setName("");
  };
  const onEnter = (action: () => void) => (e: React.KeyboardEvent) => {
    if (e.key === "Enter") action();
  };

  return (
    <div className={BAR}>
      <input
        type="number"
        aria-label="Width"
        value={width}
        onChange={(e) => setWidth(e.target.value)}
        onBlur={commit}
        onKeyDown={onEnter(commit)}
        className={SIZE_INPUT}
      />
      <span className="text-muted-foreground">×</span>
      <input
        type="number"
        aria-label="Height"
        value={height}
        onChange={(e) => setHeight(e.target.value)}
        onBlur={commit}
        onKeyDown={onEnter(commit)}
        className={SIZE_INPUT}
      />
      <input
        aria-label="Name"
        value={name}
        placeholder="Name (optional)"
        spellCheck={false}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={onEnter(save)}
        className="h-6 w-32 min-w-0 rounded-md bg-surface-raised px-2 text-ui outline-none focus:ring-1 focus:ring-ring dark:bg-background"
      />
      <Button variant="ghost" size="sm" className={cn("h-6", TOOL_BTN)} onClick={save}>
        Save
      </Button>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn("ml-auto", TOOL_BTN)}
            aria-label="Close"
            onClick={() => setViewport(sessionId, null)}
          >
            <X className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side={TIP_SIDE}>Close</TooltipContent>
      </Tooltip>
    </div>
  );
}

/// The device in use, under the toolbar for as long as one is: its name,
/// its size, rotate, and delete for a saved one.
function SizeBar({ sessionId, viewport }: { sessionId: string; viewport: Viewport }) {
  const saved = useCustomDevices();
  const own = saved.find((d) => d.id === viewport.preset);
  const device = VIEWPORT_PRESETS.find((d) => d.id === viewport.preset) ?? own;
  const [confirming, setConfirming] = useState(false);
  const apply = (next: Viewport | null) => setViewport(sessionId, next);

  if (confirming && own) {
    return (
      <div className={BAR}>
        <span className="min-w-0 truncate">Delete “{own.label}”?</span>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-6 text-destructive hover:bg-destructive/10 hover:text-destructive"
          onClick={() => {
            removeCustomDevice(own.id);
            apply(null);
          }}
        >
          Delete
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className={cn("h-6", TOOL_BTN)}
          autoFocus
          onClick={() => setConfirming(false)}
        >
          Cancel
        </Button>
      </div>
    );
  }

  return (
    <div className={BAR}>
      {device && <span className="min-w-0 truncate">{device.label}</span>}
      <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
        {viewport.width} × {viewport.height}
      </span>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className={TOOL_BTN}
            aria-label="Rotate"
            onClick={() => apply({ ...viewport, width: viewport.height, height: viewport.width })}
          >
            <RotateCcw className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side={TIP_SIDE}>Rotate</TooltipContent>
      </Tooltip>
      {own && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className={TOOL_BTN}
              aria-label={`Delete ${own.label}`}
              onClick={() => setConfirming(true)}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side={TIP_SIDE}>Delete this size</TooltipContent>
        </Tooltip>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className={cn("ml-auto", TOOL_BTN)}
            aria-label="Close"
            onClick={() => apply(null)}
          >
            <X className="size-3.5" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side={TIP_SIDE}>Close</TooltipContent>
      </Tooltip>
    </div>
  );
}

/// What to open when nothing is: this checkout's dev servers, the session's
/// own marked. Polled while on screen, since a server starting is the
/// moment the list is looked at.
function EmptyState({ sessionId, active }: { sessionId: string; active: boolean }) {
  const chromium = useChromium();
  // Nothing to open pages with yet: the download stands where the page would.
  if (chromium && chromium.state !== "ready") {
    return <ChromiumState status={chromium} />;
  }
  return <Servers sessionId={sessionId} active={active} />;
}

/// Chromium is fetched after install (see chromium.rs), and this is where the
/// reader watches it land. Failed and removed both offer the download; the
/// bar is only drawn while bytes are moving.
function ChromiumState({ status }: { status: ChromiumStatus }) {
  const percent = chromiumPercent(status);
  return (
    <div className="flex h-full items-center justify-center p-8 text-ui">
      <div className="flex w-full max-w-sm flex-col gap-3">
        <p className="text-muted-foreground">{describeChromium(status)}</p>
        {status.state === "downloading" && (
          <div className="h-1 overflow-hidden rounded-full bg-foreground/20">
            <div
              className="h-full bg-primary transition-[width] duration-300"
              style={{ width: `${percent}%` }}
            />
          </div>
        )}
        {!chromiumBusy(status) && (
          <div>
            <Button variant="outline" size="sm" onClick={() => void downloadChromium()}>
              {status.state === "failed" ? "Retry" : "Download Chromium"}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function Servers({ sessionId, active }: { sessionId: string; active: boolean }) {
  const [servers, setServers] = useState<LocalServer[]>([]);
  const recent = useHistory(sessionId, active).slice(0, RECENT);
  // Each read is a `ps` and two `lsof`s, and both mounts of this pane stay
  // mounted while hidden — so it reads only while on screen and frontmost,
  // and once more on coming back.
  const focused = useWindowFocused();
  const polling = active && focused;
  // Bumped after a share or a stop, so the row moves without waiting a poll.
  const [reread, setReread] = useState(0);
  const [sharing, setSharing] = useState<number | null>(null);
  // The first share on a machine sets up its tunnel, a wait of its own.
  const [fetching, setFetching] = useState(false);
  const [copied, copy] = useCopied();

  useEffect(() => {
    if (!polling) return;
    let live = true;
    const read = () =>
      void listLocalServers(sessionId)
        .then((list) => live && setServers(list))
        .catch(() => undefined);
    read();
    const timer = setInterval(read, 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [sessionId, polling, reread]);

  // The relay takes a moment to attach a link, so the row says so.
  const share = (port: number) => {
    setSharing(port);
    void shareReady(sessionId).then((ready) => setFetching(!ready));
    void shareServer(sessionId, port)
      .catch(() => undefined)
      .finally(() => {
        setSharing(null);
        setFetching(false);
        setReread((n) => n + 1);
      });
  };
  const unshare = (port: number) =>
    void stopShare(sessionId, port)
      .catch(() => undefined)
      .finally(() => setReread((n) => n + 1));

  // A remote session's list is its server's.
  const server = serverOfSession(sessionId);
  useServers();
  const open = (port: number) =>
    void openServer(sessionId, port)
      .then(() => trackBrowserOpen("http://localhost"))
      .catch(() => undefined);

  // One column, one left edge: the heading, the rows and the hint all start
  // at the same x, and the column as a whole sits in the middle.
  return (
    <div className="flex h-full items-center justify-center p-8 text-ui">
      <div className="flex w-full max-w-sm flex-col gap-4">
        {servers.length > 0 && (
          <section className="flex flex-col gap-1.5">
            <h3 className="px-2 pb-1 text-muted-foreground">
              {server === LOCAL ? "Running locally" : `Running on ${serverName(server)}`}
            </h3>
            {servers.map((s) => (
              // A bordered card per server, so a link under it reads as part
              // of the same thing rather than as a second row.
              <div key={s.port} className="flex flex-col rounded-lg border border-border">
                <div className="flex min-h-9 items-center gap-1 p-1">
                  <button
                    type="button"
                    onClick={() => open(s.port)}
                    className="flex min-w-0 flex-1 items-center gap-2 px-1.5 py-1 text-left hover:underline"
                  >
                    <span className="font-mono">localhost:{s.port}</span>
                    <span className="truncate text-muted-foreground">{s.process}</span>
                    {s.mine && <span className="ml-auto shrink-0 text-muted-foreground">this session</span>}
                  </button>
                  {!s.share && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => share(s.port)}
                          disabled={sharing !== null}
                          // The pane is `--background`, the outline fill's own
                          // colour, and on glass `--muted` hovers into it too.
                          className={cn("shrink-0", TOOL_BTN)}
                        >
                          {sharing === s.port ? <Spinner className="size-3.5" /> : <Share2 />}
                          {sharing !== s.port
                            ? "Get public link"
                            : fetching
                              ? "Setting up tunnel…"
                              : "Creating link…"}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>A link anyone can open, until you stop it</TooltipContent>
                    </Tooltip>
                  )}
                </div>
                {s.share && (
                  <SharedLink
                    url={s.share}
                    copied={copied === s.share}
                    onOpen={(external) =>
                      void (external
                        ? openUrl(s.share!)
                        : openInBrowser(sessionId, s.share!, true).then(() => trackBrowserOpen(s.share!))
                      ).catch(() => undefined)
                    }
                    onCopy={() => void copy(s.share!)}
                    onStop={() => unshare(s.port)}
                  />
                )}
              </div>
            ))}
          </section>
        )}
        {recent.length > 0 && (
          <section className="flex flex-col gap-0.5">
            <h3 className="px-2 pb-1 text-muted-foreground">Recently visited</h3>
            {recent.map((visit) => (
              <button
                key={visit.url}
                type="button"
                onClick={() =>
                  void openInBrowser(sessionId, visit.url, true)
                    .then(() => trackBrowserOpen(visit.url))
                    .catch(() => undefined)
                }
                className="flex min-h-7 min-w-0 items-center gap-2 rounded-md px-2 text-left hover:bg-foreground/5"
              >
                <Favicon tab={visit} />
                <span className="min-w-0 truncate">{visit.title || hostOf(visit.url)}</span>
                <span className="ml-auto min-w-0 max-w-1/2 shrink-0 truncate font-mono text-muted-foreground">
                  {bareUrl(visit.url)}
                </span>
              </button>
            ))}
          </section>
        )}
        <p className="px-2 text-muted-foreground">
          Search or enter a URL above, or open a link from the chat.
        </p>
      </div>
    </div>
  );
}

/// A dev server's public link, the lower half of its server's card. The
/// address opens in this session's browser, ⌘-click in the system one — what
/// the modifier means on every other link in the app.
function SharedLink({
  url,
  copied,
  onOpen,
  onCopy,
  onStop,
}: {
  url: string;
  copied: boolean;
  onOpen: (external: boolean) => void;
  onCopy: () => void;
  onStop: () => void;
}) {
  return (
    <div className="flex items-center gap-1.5 border-t border-border p-1 pl-2.5">
      <Globe className="size-3.5 shrink-0 text-muted-foreground" />
      <button
        type="button"
        onClick={(e) => onOpen(e.metaKey)}
        title={url}
        className="min-w-0 flex-1 truncate text-left font-mono hover:underline"
      >
        {hostOf(url)}
      </button>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label="Copy link" onClick={onCopy}>
            {copied ? <Check /> : <Copy />}
          </Button>
        </TooltipTrigger>
        <TooltipContent>{copied ? "Copied" : "Copy link"}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label="Stop sharing" onClick={onStop}>
            <X />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Stop sharing</TooltipContent>
      </Tooltip>
    </div>
  );
}
