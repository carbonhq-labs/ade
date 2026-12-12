import { lazy, Suspense, useState, type ReactNode } from "react";
import { AppWindow, ChevronRight } from "lucide-react";

import EventRow from "@/components/chat/EventRow";
import { PenNib2Outline18 } from "@/components/icons/nucleo";
import { useChatSession, useSessionPath } from "@/hooks/useChatSession";
import { surfaceView } from "@/lib/surfaceCard";
import { openSurface } from "@/lib/surfaceOpen";
import type { ToolGroup } from "@/lib/transcript";
import { fileSrc } from "@/lib/transport";
import { cn } from "@/lib/utils";
import type { FileEdit, ToolResult } from "@/types/events";

const CanvasThumbnail = lazy(() => import("@/components/canvases/sdk/CanvasThumbnail"));

/// A turn's `carbon browser` calls, or its calls on one canvas, drawn as the
/// page the agent is working on (CBN-337): what it is doing, where, and the
/// newest picture of it.
///
/// Large while the agent is still on the page, so the reader can watch it.
/// Once the agent has moved on — written something, used another tool, or
/// ended the turn — it folds to one row with a thumbnail, which is all a
/// finished stretch of browsing needs to say. Folding between steps instead
/// would flick the card small and large with every verb.
///
/// The browser's picture is the step's own, taken after it and kept with the
/// session. The canvas's is the file as it is now, re-read after each command,
/// so an older card shows the canvas's current state rather than its state then.
export default function SurfaceCard({
  group,
  settled,
  resultByCallId,
  editsByCallId,
}: {
  group: ToolGroup & { surface: "browser" | "canvas" };
  /// The agent has moved past this run.
  settled: boolean;
  resultByCallId: Map<string, ToolResult>;
  editsByCallId?: Map<string, FileEdit[]>;
}) {
  const [open, setOpen] = useState(false);
  const { sessionId } = useChatSession();
  const onServer = useSessionPath();
  const view = surfaceView(group.surface, group.calls, resultByCallId);
  const browser = view.kind === "browser";
  const canvas = view.canvas && { ...view.canvas, project: onServer(view.canvas.project) };
  const folded = settled && !view.pending;

  const where = browser ? "In-app browser" : canvas ? `Canvas · ${canvas.name}` : "Canvas";
  const Icon = browser ? AppWindow : PenNib2Outline18;
  const verb = view.pending ? (browser ? "Using the browser" : "Using the canvas") : (browser ? "Used the browser" : "Used the canvas");
  const steps = `${view.steps} ${view.steps === 1 ? "step" : "steps"}`;

  const openIt = () => {
    if (!sessionId) return;
    if (browser) openSurface({ kind: "browser", sessionId, url: view.frame?.url ?? null });
    else if (canvas) openSurface({ kind: "canvas", sessionId, canvas });
  };

  const glyph = <Icon className="size-5 text-muted-foreground/40" />;
  const picture: ReactNode = browser ? (
    view.frame ? (
      <img
        src={fileSrc(onServer(view.frame.path))}
        alt={view.frame.title ?? view.frame.url ?? "The agent's tab"}
        draggable={false}
        className={cn("w-full object-cover object-top", folded ? "h-full" : "max-h-[307px] rounded-lg border border-hairline")}
      />
    ) : view.pending ? (
      <span className="block aspect-video w-full animate-pulse rounded-lg bg-(--veil-raised)" />
    ) : folded ? glyph : null
  ) : canvas ? (
    <span
      className={cn(
        "relative flex w-full items-center justify-center overflow-hidden bg-background",
        folded ? "h-full" : "aspect-[1.75] rounded-lg border border-hairline",
      )}
    >
      <Suspense fallback={glyph}>
        <CanvasThumbnail file={canvas} archived={canvas.archived} modified={view.revision} />
      </Suspense>
    </span>
  ) : folded ? glyph : null;

  const title = (
    // Keyed so going live replaces the span, as `ToolGroupRow` does (CBN-152).
    <span key={view.pending ? "live" : "settled"} className={cn("truncate text-chat", view.pending && "shimmer-text")}>
      {view.title}
    </span>
  );
  const label = `${view.title}. ${browser ? "Open the browser" : "Open the canvas"}`;

  const calls = open && (
    <div className="flex flex-col gap-1.5 border-l border-border/60 pl-3">
      {group.calls.map((event) => (
        <EventRow key={event.id} event={event} resultByCallId={resultByCallId} editsByCallId={editsByCallId} />
      ))}
    </div>
  );

  if (folded) {
    return (
      <div className="flex flex-col gap-1.5">
        {/* Two buttons side by side rather than one inside the other: the row
            opens the page, the chevron opens the steps behind it. */}
        <div className="group/surface flex w-full items-center rounded-xl border border-hairline bg-card shadow-(--shadow-card) transition-colors hover:border-hairline-strong">
          <button type="button" onClick={openIt} aria-label={label} className="flex min-w-0 flex-1 items-center gap-3 p-2.5 text-left">
            <span className="flex h-16 w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-hairline bg-background">
              {picture}
            </span>
            <span className="flex min-w-0 flex-col gap-0.5">
              {title}
              <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <Icon className="size-3.5 shrink-0" />
                <span className="truncate">{where}</span>
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => setOpen((prev) => !prev)}
            aria-expanded={open}
            aria-label={open ? `Hide the ${steps}` : `Show the ${steps}`}
            className="group/chevron mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ChevronRight
              className={cn(
                "size-3.5 transition-all",
                open ? "rotate-90 opacity-100" : "opacity-0 group-hover/surface:opacity-100 group-focus-visible/chevron:opacity-100",
              )}
            />
          </button>
        </div>
        {calls}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        onClick={openIt}
        aria-label={label}
        className="flex w-full max-w-[461px] flex-col gap-2.5 rounded-xl border border-hairline bg-card p-2.5 text-left shadow-(--shadow-card) transition-colors hover:border-hairline-strong"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <span className="relative flex size-6.5 shrink-0 items-center justify-center text-muted-foreground">
            <Icon className="size-4" />
            {view.pending && (
              <span className="absolute right-0 bottom-0 size-1.5 rounded-full bg-accent-add ring-2 ring-card" />
            )}
          </span>
          <span className="flex min-w-0 flex-col">
            {title}
            <span className="truncate text-xs text-muted-foreground">{where}</span>
          </span>
        </span>
        {picture}
      </button>

      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="group/surface flex w-fit items-center gap-2 text-left text-chat text-muted-foreground"
      >
        <span>{verb}</span>
        {view.steps > 1 && <span className="tabular-nums">{steps}</span>}
        <ChevronRight
          className={cn(
            "size-3 shrink-0 transition-all",
            open ? "rotate-90 opacity-100" : "opacity-0 group-hover/surface:opacity-100 group-focus-visible/surface:opacity-100",
          )}
        />
      </button>
      {calls}
    </div>
  );
}
