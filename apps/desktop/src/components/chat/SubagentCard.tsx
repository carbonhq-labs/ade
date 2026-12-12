import { memo, useEffect, useMemo, useState, type CSSProperties } from "react";
import { Check, Users } from "lucide-react";

import SubagentAvatar from "@/components/SubagentAvatar";
import { Button } from "@/components/ui/button";
import Spinner from "@/components/ui/spinner";
import { subagentAvatar } from "@/lib/subagentAvatars";
import { compactTokens } from "@/lib/format";
import { cardSummary, clock, isLive, laneOf, laneParts, type Lane } from "@/lib/subagentCard";
import type { SubagentRun, ToolGroup } from "@/lib/transcript";
import { cn } from "@/lib/utils";
import type { ToolResult } from "@/types/events";
import "./SubagentCard.css";

/// Back-to-back subagents as one card, a lane each (CBN-356): who is working,
/// what on, and how far through, without opening the panel. A lane opens the
/// panel on its run, where the work itself lives.
export default memo(function SubagentCard({
  group,
  subagentById,
  resultByCallId,
  onOpen,
  onStopTask,
}: {
  group: ToolGroup;
  subagentById: Map<string, SubagentRun>;
  resultByCallId: Map<string, ToolResult>;
  onOpen: (id: string) => void;
  onStopTask?: (taskId: string) => void;
}) {
  // Memoized so the clock's tick redraws without re-walking every run's log for
  // its todo list; a new event hands down new maps and rebuilds them.
  const lanes = useMemo(() => group.calls.map((call) => {
    const id = call.payload.type === "tool_call_started" ? call.payload.callId : call.id;
    return laneOf(call, subagentById.get(id), resultByCallId.get(id));
  }), [group.calls, subagentById, resultByCallId]);
  const anyLive = lanes.some(isLive);
  const now = useNow(anyLive);
  const summary = cardSummary(lanes, now);
  const stoppable = lanes.filter((lane) => lane.state === "working" && lane.taskId !== null);

  return (
    <div className="@container w-full max-w-xl rounded-xl border border-hairline bg-card p-1.5 shadow-(--shadow-card)">
      {/* On the lanes' own columns: the mark centred over the avatars, the title
          starting where the agents' names do. */}
      <div className="flex min-h-8 items-center gap-3 px-2 pt-1 pb-1.5">
        <span className={cn("grid w-8 shrink-0 place-items-center", summary.succeeded ? "text-accent-add" : "text-muted-foreground")}>
          {anyLive ? <Spinner className="size-4" /> : summary.succeeded ? <Check className="size-4" /> : <Users className="size-4" />}
        </span>
        <span className="flex min-w-0 flex-1 items-baseline gap-2 text-ui">
          <span className="truncate font-medium">{summary.title}</span>
          {summary.elapsed !== null && (
            <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{clock(summary.elapsed)}</span>
          )}
          <span className="hidden shrink-0 text-xs tabular-nums text-muted-foreground @sm:inline">
            · {summary.steps}
          </span>
        </span>
        {onStopTask && stoppable.length > 0 && (
          <Button
            variant="outline"
            size="xs"
            className="shrink-0"
            onClick={() => stoppable.forEach((lane) => onStopTask(lane.taskId!))}
          >
            {stoppable.length > 1 ? "Stop all" : "Stop"}
          </Button>
        )}
      </div>
      <div className="flex flex-col">
        {lanes.map((lane) => (
          // Only a live lane reads the clock, so a settled one skips the tick.
          <LaneRow key={lane.id} lane={lane} now={isLive(lane) ? now : 0} onOpen={onOpen} />
        ))}
      </div>
    </div>
  );
});

/// The wall clock, ticking once a second only while something is still running.
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

const LaneRow = memo(function LaneRow({ lane, now, onOpen }: { lane: Lane; now: number; onOpen: (id: string) => void }) {
  const color = useMemo(() => subagentAvatar(lane.id).color, [lane.id]);
  const [showError, setShowError] = useState(false);
  const live = isLive(lane);
  // An ended lane with no end on record says no time at all rather than
  // measuring to now, which on a reopened session reads as a day of work.
  const end = live ? now : lane.endedAt;
  const took = lane.startedAt !== null && end !== null ? clock(Math.max(0, end - lane.startedAt)) : null;
  const line = laneLine(lane, took);
  // A spawn refused before it started has no run for the panel to show, so its
  // row opens the error it was refused with instead.
  const errorOnly = !lane.hasRun && lane.error !== null;

  return (
    <div style={{ "--lane": color } as CSSProperties}>
      <button
        type="button"
        onClick={() => (errorOnly ? setShowError((open) => !open) : onOpen(lane.id))}
        aria-expanded={errorOnly ? showError : undefined}
        data-state={lane.state}
        className="subagent-lane grid w-full cursor-pointer grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-accent/50 @lg:grid-cols-[2rem_minmax(0,1.2fr)_minmax(0,1fr)_auto]"
      >
        <span className="subagent-badge grid size-8 place-items-center rounded-lg">
          <SubagentAvatar seed={lane.id} state={lane.state} />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-ui font-medium">{lane.name}</span>
          <span className={cn("min-w-0 max-w-fit truncate text-xs", lane.state === "working" ? "shimmer-text" : "text-muted-foreground")}>
            {line}
          </span>
        </span>
        <Track lane={lane} />
        {/* A fixed minimum so every lane's track ends at the same place, whatever its tag says. */}
        <span className="col-start-3 row-start-1 flex justify-end @lg:col-start-4 @lg:min-w-[5.5rem]">
          <LaneTag state={lane.state} />
        </span>
      </button>
      {errorOnly && showError && (
        <p className="mx-2 mb-2 ml-13 text-xs whitespace-pre-wrap break-words text-muted-foreground">{lane.error}</p>
      )}
    </div>
  );
});

function laneLine(lane: Lane, took: string | null): string {
  const after = took ? ` after ${took}` : "";
  switch (lane.state) {
    case "starting":
      return "Starting…";
    case "working":
      return lane.status ?? "Working…";
    case "stopped":
      return `Stopped${after}`;
    case "failed":
      return lane.error?.split("\n")[0] ?? `Failed${after}`;
    case "done":
      return [took ? `Finished in ${took}` : "Finished", lane.tokens ? `${compactTokens(lane.tokens)} tokens` : null]
        .filter(Boolean)
        .join(" · ");
  }
}

/// Below the card's wide width the track drops to its own line under the name.
function Track({ lane }: { lane: Lane }) {
  const parts = laneParts(lane);
  return (
    <span aria-hidden className="subagent-track col-start-2 col-end-4 row-start-2 flex gap-[3px] @lg:col-start-3 @lg:col-end-4 @lg:row-start-1">
      {parts.map((part, i) => (
        <i key={i} data-part={part} />
      ))}
    </span>
  );
}

function LaneTag({ state }: { state: Lane["state"] }) {
  const base = "inline-flex h-5 items-center gap-1 rounded-full px-2 text-xs whitespace-nowrap";
  switch (state) {
    case "starting":
      return <span className={cn(base, "bg-muted text-muted-foreground")}>Starting</span>;
    case "working":
      return (
        <span className={cn(base, "subagent-tag-working text-foreground")}>
          <Spinner className="size-2.5" />
          Working
        </span>
      );
    case "done":
      return (
        <span className={cn(base, "bg-accent-add/12 text-accent-add")}>
          <Check className="size-3" />
          Done
        </span>
      );
    case "stopped":
      return <span className={cn(base, "bg-muted text-muted-foreground")}>Stopped</span>;
    case "failed":
      return <span className={cn(base, "bg-destructive/12 text-destructive")}>Failed</span>;
  }
}
