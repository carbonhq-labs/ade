import { checklistHistory, type Todo } from "@/lib/todos";
import { isAbandoned, type SubagentRun } from "@/lib/transcript";
import type { AgentEvent, ToolResult } from "@/types/events";

export type LaneState = "starting" | "working" | "done" | "failed" | "stopped";

/// One agent's lane in the subagent card (CBN-356), read off its spawning call
/// and its run.
export type Lane = {
  /// The spawning call's id, which is also the run's id and the bot's seed.
  id: string;
  name: string;
  state: LaneState;
  /// The harness's handle for `stop_task`. Null where there is nothing to stop.
  taskId: string | null;
  /// The run's newest progress line while it works. Null once it ends, where the
  /// card says how long it took instead.
  status: string | null;
  /// The error a failed call answered with.
  error: string | null;
  /// Whether the harness reported a run, so the panel has something to open on.
  /// A spawn refused before it started has none.
  hasRun: boolean;
  /// The agent's own todo list, which is what the track counts when it has one.
  todos: Todo[] | null;
  startedAt: number | null;
  endedAt: number | null;
  tokens: number | null;
};

const time = (ts: string | null | undefined) => {
  const t = ts ? Date.parse(ts) : NaN;
  return Number.isNaN(t) ? null : t;
};

/// How a run ended, from the most specific word available: its own completion
/// status first, then how its call was answered.
///
/// Only `completed` is a success. A run that never said is done only where its
/// call answered at the end of the work: a background agent's call answers at
/// launch, so one whose child died before reporting back would read as Done.
function ended(run: SubagentRun, result: ToolResult | undefined): LaneState {
  if (run.outcome === "completed") return "done";
  if (run.outcome === "failed") return "failed";
  if (run.outcome) return "stopped";
  if (result?.isError) return "failed";
  if (!result || isAbandoned(result) || run.background) return "stopped";
  return "done";
}

/// A failed call's answer, which is the only account of why a spawn the
/// harness refused never started.
function errorOf(result: ToolResult | undefined): string | null {
  return result?.isError ? result.text.trim() || null : null;
}

/// The lane for one spawning call.
export function laneOf(call: AgentEvent, run: SubagentRun | undefined, result: ToolResult | undefined): Lane {
  const started = call.payload.type === "tool_call_started" ? call.payload : null;
  const input = (started?.input ?? null) as Record<string, unknown> | null;
  const asked = typeof input?.description === "string" && input.description.trim() ? input.description.trim() : null;
  const id = started?.callId ?? call.id;
  const name = run?.description ?? asked ?? run?.label ?? "Subagent";
  const startedAt = time(call.ts);

  // The call is logged before the run's first lifecycle event, so a lane with no
  // run yet is one the harness has not started; an answer with no run behind it
  // is a spawn that ended before it reported anything.
  if (!run) {
    const state: LaneState = !result ? "starting" : isAbandoned(result) ? "stopped" : result.isError ? "failed" : "done";
    return {
      id, name, state, taskId: null, status: null, error: errorOf(result), hasRun: false, todos: null,
      startedAt, endedAt: null, tokens: null,
    };
  }

  const todos = checklistHistory(run.events).current;
  const tokens = run.usage?.totalTokens ?? null;
  if (!run.done) {
    const status = run.status ?? (run.lastTool ? `Using ${run.lastTool}` : null);
    return {
      id, name, state: "working", taskId: run.taskId, status, error: null, hasRun: true, todos, startedAt,
      endedAt: null, tokens,
    };
  }
  const last = run.events.length ? run.events[run.events.length - 1].ts : null;
  return {
    id, name, state: ended(run, result), taskId: null, status: null, error: errorOf(result), hasRun: true,
    todos, startedAt, endedAt: time(run.endedAt) ?? time(last), tokens,
  };
}

export const isLive = (lane: Lane) => lane.state === "starting" || lane.state === "working";

/// Each part of the lane's track. A todo list gives one part per item; a lane
/// without one is a single part for the whole run. An agent that finished is
/// full whatever its list says, since agents routinely leave the last item
/// unticked; one that was stopped or failed keeps what it actually did.
export function laneParts(lane: Lane): ("on" | "run" | "off")[] {
  const live = isLive(lane);
  if (lane.state === "done") return (lane.todos?.length ? lane.todos : [null]).map(() => "on");
  // A failed run's single part fills red; a stopped one stays empty, since full
  // grey read as finished.
  if (!lane.todos?.length) return [lane.state === "working" ? "run" : lane.state === "failed" ? "on" : "off"];
  return lane.todos.map((todo) =>
    todo.status === "completed" ? "on" : todo.status === "in_progress" && live ? "run" : "off");
}

/// The track's parts as `[filled, total]`.
export function laneSteps(lane: Lane): [number, number] {
  const parts = laneParts(lane);
  return [parts.filter((part) => part === "on").length, parts.length];
}

/// The card's header, summed over its lanes.
export function cardSummary(lanes: Lane[], now: number) {
  const live = lanes.filter(isLive).length;
  let done = 0;
  let total = 0;
  for (const lane of lanes) {
    const [d, t] = laneSteps(lane);
    done += d;
    total += t;
  }
  const starts = lanes.flatMap((lane) => (lane.startedAt === null ? [] : [lane.startedAt]));
  const ends = lanes.flatMap((lane) => (lane.endedAt === null ? [] : [lane.endedAt]));
  const start = starts.length ? Math.min(...starts) : null;
  // A finished card stops its clock at the last agent's end, so reopening the
  // session later never reads as hours of work.
  const end = live ? now : ends.length ? Math.max(...ends) : start;
  const agents = lanes.length === 1 ? "1 agent" : `${lanes.length} agents`;
  const all = (state: LaneState) => lanes.every((lane) => lane.state === state);
  return {
    live,
    /// Every agent finished on its own terms, which is what earns the green check.
    succeeded: all("done"),
    title: live ? `${agents} working` : all("stopped") ? `${agents} stopped` : all("failed") ? `${agents} failed`
      : `${agents} finished`,
    elapsed: start !== null && end !== null ? Math.max(0, end - start) : null,
    steps: `${done} of ${total} step${total === 1 ? "" : "s"}`,
  };
}

/// `m:ss`, or `h:mm:ss` past an hour, as a stopwatch reads.
export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}
