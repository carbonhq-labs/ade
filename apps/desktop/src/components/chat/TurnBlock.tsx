import { TurnClock } from "./WorkingIndicator";
import { ThreadActivity } from "../workspace/ThreadActivity";
import { turnStartedAt } from "@/lib/transcript";
import { useWorkspacePreview } from "@/components/WorkspacePreview";
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";

import AssistantMessage from "@/components/chat/AssistantMessage";
import EventRow from "@/components/chat/EventRow";
import GeneratedImage from "@/components/chat/GeneratedImage";
import MediaRow from "@/components/chat/MediaRow";
import SubagentCard from "@/components/chat/SubagentCard";
import SubagentRow from "@/components/chat/SubagentRow";
import SurfaceCard from "@/components/chat/SurfaceCard";
import ToolGroupRow from "@/components/chat/ToolGroupRow";
import UserMessage from "@/components/chat/UserMessage";
import { drawsSameTurn, finalTextSegment, GROUP_MIN, isToolGroup, messageView, newestRow, rendersRow, foldedMedia, segmentWork, type MessageItem, type RowStamps, type SubagentRun, type TranscriptView, type Turn, type TurnSegment, type WorkItem } from "@/lib/transcript";
import type { FileEdit, ToolResult } from "@/types/events";
import { cn } from "@/lib/utils";

type TurnBlockProps = {
  turn: Turn;
  subagentById: Map<string, SubagentRun>;
  resultByCallId: Map<string, ToolResult>;
  editsByCallId?: Map<string, FileEdit[]>;
  onOpenSubagent: (id: string) => void;
  /// Stops one subagent by its task id, for the subagent card's Stop all.
  onStopTask?: (taskId: string) => void;
  /// Opens the session that relayed a prompt, for a `user_message` that carries
  /// a sender. Reaches both the turn's own prompt and any queued one inside it.
  onOpenSession: (sessionId: string) => void;
  /// Trails the turn's work inside this block's own stack. The thinking
  /// indicator and the streaming preview both go here rather than after the
  /// block, so they sit at the same gap the committed event will — placing them
  /// outside left them at the between-turn gap, and the content that replaced
  /// them jumped up by the difference.
  footer?: ReactNode;
  /// Every step, or only what the agent said and made — see `TranscriptView`.
  view?: TranscriptView;
  /// Time lines above this turn's rows, by row key. Messages view only.
  stamps?: RowStamps;
};

/// How many rendered rows a turn must have before it collapses behind its
/// summary. Fewer than this and the collapse costs a click to reveal less than
/// the summary line it stood in for.
///
/// Separate from `GROUP_MIN` because they answer different questions — that one
/// is how many *calls* make a group, this is how many *rows* make a collapse —
/// but not independent of it: grouping runs first, so a group is already one row
/// by the time this counts. Keeping this at or above `GROUP_MIN` is what stops a
/// run too short to group from collapsing a turn on its own.
const COLLAPSE_MIN = 3;

// Tune either constant freely, but not past the other: this throws on load
// rather than letting the pairing silently reintroduce ungrouped repeats inside
// a collapsed turn.
if (GROUP_MIN > COLLAPSE_MIN) {
  throw new Error(
    `GROUP_MIN (${GROUP_MIN}) must not exceed COLLAPSE_MIN (${COLLAPSE_MIN}) — ` +
      "runs too short to group would still collapse a turn on their own.",
  );
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/// The same vocabulary as the turn-level summary, per stretch. "step" is the
/// floor for a segment whose rows are all things the parts don't name
/// (reasoning, edits) — a summary line that says nothing offers nothing.
function segmentLabel(seg: Pick<TurnSegment, "toolCalls" | "messages" | "rows">) {
  const parts: string[] = [];
  if (seg.toolCalls) parts.push(plural(seg.toolCalls, "tool call"));
  if (seg.messages) parts.push(plural(seg.messages, "message"));
  return parts.join(" · ") || plural(seg.rows, "step");
}

/// The muted, centered time line an Atom chat draws above a message.
export function TimeStamp({ ts, label }: { ts: string; label: string }) {
  return (
    <time className="block py-1 text-center text-xs text-muted-foreground" dateTime={ts}>
      {label}
    </time>
  );
}

/// One turn, drawn the way its chat's `view` asks.
export default memo(function TurnBlock(props: TurnBlockProps) {
  return props.view === "messages" ? <MessageTurn {...props} /> : <WorkTurn {...props} />;
}, drawsTheSame);

/// A turn as an Atom draws it: the prompt the user typed, then each message and
/// each thing a tool made, in order. No tool row, no summary line, nothing folds.
function MessageTurn({ turn, resultByCallId, editsByCallId, onOpenSession, footer, stamps }: TurnBlockProps) {
  const stampFor = (key: string) => {
    const stamp = stamps?.get(key);
    return stamp && <TimeStamp key={`${key}-stamp`} {...stamp} />;
  };
  const renderItem = (item: MessageItem) => {
    switch (item.kind) {
      case "prompt":
        return <UserMessage key={item.key} {...userProps(turn)} reactable onOpenSession={onOpenSession} />;
      case "text":
        return <div key={item.key} className="atom-message">
          <div className="atom-bubble"><AssistantMessage text={item.text} reactionMessageId={item.messageId} /></div>
        </div>;
      case "media":
        return <MediaRow key={item.key} media={item.media} />;
      case "generation":
        return <GeneratedImage key={item.key} result={resultByCallId.get(item.callId)} />;
      case "event":
        return (
          <EventRow
            key={item.key}
            event={item.event}
            reactable
            resultByCallId={resultByCallId}
            editsByCallId={editsByCallId}
            onOpenSession={onOpenSession}
          />
        );
    }
  };

  return (
    <div className="chat-turn atom-turn atom-group live-atom">
      {messageView(turn, resultByCallId).flatMap((item) => [stampFor(item.key), renderItem(item)])}
      {footer}
    </div>
  );
}

/// One turn: the user's prompt, a collapsed summary of the work, and the final
/// answer. Expanding reveals the intermediate steps.
function WorkTurn({
  turn,
  subagentById,
  resultByCallId,
  editsByCallId,
  onOpenSubagent,
  onStopTask,
  onOpenSession,
  footer,
}: TurnBlockProps) {
  // Per segment, not per turn: a stretch of work between queued prompts opens
  // and closes on its own, so peeking at one leaves the others collapsed. Keyed
  // by index, which is stable here — a running turn only ever appends to its
  // last segment or opens a new one after it. A turn without queued prompts is
  // one segment, so this is the old whole-turn toggle in that case.
  const preview = useWorkspacePreview();
  const [openSegments, setOpenSegments] = useState<Record<number, boolean>>({});

  const running = turn.completed === null;
  const startedAt = running && turnStartedAt(turn);

  // `finalText` duplicates the turn's last `assistant_text`, so the collapsed
  // view renders it in that message's place rather than alongside it. A running
  // turn has no `finalText` yet, so its work stays visible instead.
  //
  // `rows` rather than `work.length` or the summary counts: a turn whose only
  // work *is* that final message has nothing left to reveal and would offer an
  // empty toggle. See `COLLAPSE_MIN` for why the threshold is what it is.
  const collapsible = !running && turn.rows >= COLLAPSE_MIN;

  // A running turn is cut the same way, so the stretches before a queued prompt
  // already sit in the shape they will finish in and only the stretch being
  // worked on is live.
  const segments = segmentWork(turn, running ? resultByCallId : undefined);
  const answerExpanded = collapsible && openSegments[finalTextSegment(segments, turn.finalText)];
  // What the agent did last, which a browser card stays large for.
  const lastRow = newestRow(turn.work);

  /// One work item, shared by the expanded walk and a segment's queued prompt
  /// so the two views cannot drift on how a row draws.
  const renderItem = (item: WorkItem) => {
    if (isToolGroup(item)) {
      if (item.agents) {
        return (
          <SubagentCard
            key={item.key}
            group={item}
            subagentById={subagentById}
            resultByCallId={resultByCallId}
            onOpen={onOpenSubagent}
            onStopTask={onStopTask}
          />
        );
      }
      if (item.surface) {
        return (
          <SurfaceCard
            key={item.key}
            group={{ ...item, surface: item.surface }}
            settled={!running || item !== lastRow}
            resultByCallId={resultByCallId}
            editsByCallId={editsByCallId}
          />
        );
      }
      return (
        <ToolGroupRow
          key={item.key}
          group={item}
          resultByCallId={resultByCallId}
          editsByCallId={editsByCallId}
        />
      );
    }

    const run =
      item.payload.type === "tool_call_started"
        ? subagentById.get(item.payload.callId)
        : undefined;

    // An `inline` run draws its spawning tool row, which for a harness that
    // reports nothing about the child is the whole run — see `SubagentRun`.
    return run && !run.inline ? (
      <SubagentRow key={item.id} run={run} onOpen={onOpenSubagent} />
    ) : (
      <EventRow
        key={item.id}
        event={item}
        subagentWorking={run ? !run.done : undefined}
        resultByCallId={resultByCallId}
        editsByCallId={editsByCallId}
        onOpenSession={onOpenSession}
      />
    );
  };

  if (preview?.Turn) return <preview.Turn turn={turn} results={resultByCallId} renderItem={renderItem}
    prompt={turn.prompt && <UserMessage {...userProps(turn)} onOpenSession={onOpenSession} />} />;

  return (
    <div className="chat-turn thread-turn">
      {turn.prompt && <UserMessage {...userProps(turn)} onOpenSession={onOpenSession} />}

      {segments.map((seg, i) => {
        const open = !!openSegments[i];
        const toggle = () => setOpenSegments((prev) => ({ ...prev, [i]: !prev[i] }));
        // A checklist or a browser card mid-turn leaves the work before it live,
        // so the turn does not fold behind it while still being worked on.
        const liveTail = running && (i === segments.length - 1 || (!!seg.trailing &&
          (isToolGroup(seg.trailing) || seg.trailing.payload.type === "task_list_updated")));
        const fold = !liveTail && (collapsible || running) && !seg.running;
        const media = fold && !open ? foldedMedia(seg, turn.finalText, resultByCallId) : [];
        return (
          <Fragment key={i}>
            {liveTail ? (
              seg.items.some(rendersRow) && <>
                {startedAt && i === segments.length - 1 && <div className="flex items-center gap-1 text-chat text-muted-foreground">
                  Working for <TurnClock startedAt={startedAt}/><ThreadActivity/>
                </div>}
                <LiveWork items={seg.items} open={open} onToggle={toggle} renderItem={renderItem} />
              </>
            ) : (
              <>
                {fold && seg.rows > 0 && <SummaryToggle label={segmentLabel(seg)} open={open} onToggle={toggle} />}
                {media.length > 0 && <MediaRow media={media} />}
                {(!fold || open) && seg.items.map(renderItem)}
              </>
            )}
            {seg.trailing && renderItem(seg.trailing)}
          </Fragment>
        );
      })}

      {!answerExpanded && collapsible && turn.finalText && <AssistantMessage text={turn.finalText} />}

      {footer}

      {turn.completed && (
        <EventRow
          event={turn.completed}
          resultByCallId={resultByCallId}
          editsByCallId={editsByCallId}
        />
      )}
    </div>
  );
}

function SummaryToggle({
  label,
  open,
  onToggle,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="group/turn flex items-center gap-2 text-left text-chat text-muted-foreground"
    >
      <span className="tabular-nums">{label}</span>
      <ChevronRight
        className={cn(
          "size-3 shrink-0 transition-all",
          open ? "rotate-90 opacity-100" : "opacity-0 group-hover/turn:opacity-100",
        )}
      />
    </button>
  );
}

/// How many of a running turn's newest rows stay on screen. Older ones fold
/// behind the summary line the finished turn draws, so a long turn stops
/// growing down the screen and lands already in its finished shape.
const LIVE_ROWS = 7;

/// The stretch of a running turn being worked on. Until it holds more than
/// `LIVE_ROWS` rows it draws them as they come. Past that the window over them
/// slides rather than snapping, so a row leaving it scrolls up under the
/// summary line and fades out. Rows vary in height, so the window is measured:
/// its top is the oldest row still shown, its height everything below that.
function LiveWork({
  items,
  open,
  onToggle,
  renderItem,
}: {
  items: WorkItem[];
  open: boolean;
  onToggle: () => void;
  renderItem: (item: WorkItem) => ReactNode;
}) {
  const [view, setView] = useState<{ offset: number; height: number } | null>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const rows = items.filter(rendersRow);
  const hidden = rows.slice(0, Math.max(0, rows.length - LIVE_ROWS));

  const measure = useCallback(() => {
    const inner = innerRef.current;
    if (!inner) return;
    const first = inner.children[Math.max(0, inner.children.length - LIVE_ROWS)] as HTMLElement | undefined;
    const offset = first?.offsetTop ?? 0;
    const height = inner.offsetHeight - offset;
    setView((v) => (v && v.offset === offset && v.height === height ? v : { offset, height }));
  }, []);

  useLayoutEffect(measure);
  // A row growing on its own — expanded, or a message wrapping as the pane
  // narrows — moves the window too, and no render of this one says so.
  useEffect(() => {
    const observer = new ResizeObserver(measure);
    if (innerRef.current) observer.observe(innerRef.current);
    return () => observer.disconnect();
  }, [measure]);

  const windowed = !open && hidden.length > 0 && view !== null;
  let toolCalls = 0;
  let messages = 0;
  for (const item of hidden) {
    if (isToolGroup(item)) toolCalls += item.calls.length;
    else if (item.payload.type === "tool_call_started") toolCalls += 1;
    else if (item.payload.type === "assistant_text") messages += 1;
  }

  return (
    <>
      {hidden.length > 0 && (
        <SummaryToggle
          label={segmentLabel({ toolCalls, messages, rows: hidden.length })}
          open={open}
          onToggle={onToggle}
        />
      )}
      {/* Clipped only while a window is up: a row's own overflow — a table's
          copy menu hangs below its box — must reach past the edge otherwise.
          The fade is the design: the oldest row shown is the next to leave. */}
      <div
        className={cn(
          "chat-live-window transition-[height] duration-300 ease-out",
          windowed && "overflow-hidden workspace-window",
        )}
        style={windowed ? { height: view.height } : undefined}
      >
        <div
          ref={innerRef}
          // The slide runs only while windowed: opening the fold drops the clip
          // at once, and rows still sliding back down would spill over the
          // summary above for the length of it.
          className={cn("chat-live-rows relative flex flex-col gap-3", windowed && "transition-transform duration-300 ease-out")}
          style={windowed ? { transform: `translateY(${-view.offset}px)` } : undefined}
        >
          {rows.map((item, i) => (
            // A row above the window is clipped, not gone: `inert` keeps focus
            // out of it, or tabbing in would scroll this box under the transform.
            <div key={isToolGroup(item) ? item.key : item.id} inert={windowed && i < hidden.length}>
              {renderItem(item)}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

/// Whether a turn would draw what it drew last time — its callbacks and footer
/// by identity, its data by [`drawsSameTurn`].
function drawsTheSame(a: TurnBlockProps, b: TurnBlockProps): boolean {
  return (
    a.footer === b.footer &&
    a.view === b.view &&
    sameStamps(a.stamps, b.stamps) &&
    a.onOpenSubagent === b.onOpenSubagent &&
    a.onStopTask === b.onStopTask &&
    a.onOpenSession === b.onOpenSession &&
    drawsSameTurn(a, b)
  );
}

/// Compared by content: the parent builds a fresh map for every render.
function sameStamps(a: RowStamps | undefined, b: RowStamps | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.size !== b.size) return false;
  for (const [key, stamp] of a) {
    const other = b.get(key);
    if (other?.ts !== stamp.ts || other.label !== stamp.label) return false;
  }
  return true;
}

/// `prompt` is always a `user_message` here — the grouping only opens a turn on
/// one — but the payload union has to be narrowed for the props to typecheck.
function userProps(turn: Turn) {
  const payload = turn.prompt?.payload;
  return payload?.type === "user_message"
    ? {
        eventId: turn.prompt?.id,
        text: payload.text,
        images: payload.images,
        issues: payload.issues,
        mcpServers: payload.mcpServers,
        annotations: payload.annotations,
        from: payload.from,
        cwd: payload.cwd,
        ts: turn.prompt?.ts,
      }
    : { text: "" };
}
