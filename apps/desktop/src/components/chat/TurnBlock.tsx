import { messageTime } from "@/lib/format";
import { useChatSession } from "@/hooks/useChatSession";
import { ThreadWork } from "./ThreadWork";
import { StreamingActivity, ThreadActivityRow } from "./ThreadActivityRow";
import { turnStartedAt } from "@/lib/transcript";
import { useWorkspacePreview } from "@/components/WorkspacePreview";
import { Fragment, memo, useContext, type ReactNode } from "react";
import AtomAvatar from "../atoms/AtomAvatar";
import { AtomConversation } from "../atoms/AtomConversation";

import AssistantMessage from "@/components/chat/AssistantMessage";
import EventRow from "@/components/chat/EventRow";
import GeneratedImage from "@/components/chat/GeneratedImage";
import MediaRow from "@/components/chat/MediaRow";
import SubagentCard from "@/components/chat/SubagentCard";
import SubagentRow from "@/components/chat/SubagentRow";
import SurfaceCard from "@/components/chat/SurfaceCard";
import ToolGroupRow from "@/components/chat/ToolGroupRow";
import UserMessage from "@/components/chat/UserMessage";
import { drawsSameTurn, hasFinalMessage, isToolGroup, messageView, newestRow, rendersRow, foldedMedia, segmentWork, type MessageItem, type RowStamps, type SubagentRun, type TranscriptView, type Turn, type WorkItem } from "@/lib/transcript";
import type { FileEdit, ToolResult } from "@/types/events";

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
  live?: boolean;
  streamingActivity?: boolean;
  thinkingTokens?: number;
  writingAt?: string | null;
  /// Every step, or only what the agent said and made — see `TranscriptView`.
  view?: TranscriptView;
  /// Time lines above this turn's rows, by row key. Messages view only.
  stamps?: RowStamps;
};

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
          <AssistantMessage text={item.text} reactionMessageId={item.messageId} />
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

  const atom = useContext(AtomConversation);
  const rows: ReactNode[] = [];
  let group: ReactNode[] = [];
  const stamp = turn.completed?.ts ?? turn.prompt?.ts;
  function flush() {
    if (!group.length) return;
    rows.push(<div className="atom-group" key={"group-" + rows.length}>
      {atom && <>
        <div className="atom-reply-avatar">
          <AtomAvatar look={atom.look} size={24} railIcon presence={turn.completed ? "idle" : atom.presence} />
        </div>
        <div className="atom-sender">{atom.name}{stamp && <time dateTime={stamp}>{messageTime(stamp)}</time>}</div>
      </>}
      {group}
    </div>);
    group = [];
  }
  for (const item of messageView(turn, resultByCallId)) {
    const stamp = stampFor(item.key);
    const reply = item.kind === "text" || item.kind === "media" || item.kind === "generation";
    if (stamp || !reply) flush();
    if (stamp) rows.push(stamp);
    (reply ? group : rows).push(renderItem(item));
  }
  if (footer) group.push(<Fragment key="live">{footer}</Fragment>);
  if (turn.completed?.payload.type === "turn_completed" && turn.completed.payload.stopReason === "interrupted") {
    group.push(<span key="stopped" className="atom-progress">Stopped</span>);
  }
  flush();
  return <div className="chat-turn atom-turn live-atom">{rows}</div>;
}

function WorkTurn({
  turn,
  subagentById,
  resultByCallId,
  editsByCallId,
  onOpenSubagent,
  onStopTask,
  onOpenSession,
  footer,
  live,
  streamingActivity,
  thinkingTokens,
  writingAt,
}: TurnBlockProps) {
  const preview = useWorkspacePreview();

  const running = turn.completed === null;
  const { sessionId } = useChatSession();
  const segments = segmentWork(turn, running ? resultByCallId : undefined);
  const timeOf = (item: WorkItem | null) => {
    if (!item) return null;
    const { payload, ts } = isToolGroup(item) ? item.calls[0] : item;
    return payload.type === "assistant_text" ? payload.startedAt ?? ts : ts;
  };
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
        const tail = i === segments.length - 1;
        const active = !!live && tail;
        const start = i ? timeOf(segments[i - 1].trailing) : turnStartedAt(turn);
        const end = timeOf(seg.trailing) ?? turn.completed?.ts ?? writingAt;
        const media = active || seg.running ? [] : foldedMedia(seg, turn.finalText, resultByCallId);
        const items = seg.items.filter(rendersRow);
        const previewing = active && sessionId && (streamingActivity || (!seg.running && thinkingTokens != null));
        return (
          <Fragment key={i}>
            {seg.running && !active ? items.map(renderItem) : (active || items.length > 0) && (
              <ThreadWork key={active ? "live" : "done"} items={items} start={Date.parse(start ?? "")}
                end={end ? Date.parse(end) : undefined} live={active}
                media={media.length > 0 && <MediaRow media={media} />}
                preview={previewing ? expanded => <StreamingActivity sessionId={sessionId} expanded={expanded}
                  tokens={thinkingTokens ?? 0}/> : undefined}
                render={(item, expanded) => <ThreadActivityRow item={item} results={resultByCallId}>
                  {expanded && renderItem(item)}
                </ThreadActivityRow>} />
            )}
            {seg.trailing && renderItem(seg.trailing)}
          </Fragment>
        );
      })}

      {turn.finalText && !hasFinalMessage(segments, turn.finalText) &&
        <AssistantMessage text={turn.finalText} ts={turn.completed?.ts} />}

      {turn.completed?.payload.type === "turn_completed" && turn.completed.payload.stopReason === "interrupted" &&
        <span className="text-muted-foreground">Stopped</span>}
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

/// Whether a turn would draw what it drew last time — its callbacks and footer
/// by identity, its data by [`drawsSameTurn`].
function drawsTheSame(a: TurnBlockProps, b: TurnBlockProps): boolean {
  return (
    a.footer === b.footer &&
    a.live === b.live &&
    a.streamingActivity === b.streamingActivity &&
    a.thinkingTokens === b.thinkingTokens &&
    a.writingAt === b.writingAt &&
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
