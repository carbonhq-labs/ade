import { Brain, Files, GitBranch, Globe, MessageSquare, Search, SquareTerminal, Wrench } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { useStreamingBlock } from "@/hooks/useStreamingBlock";
import { countChanges, editSides } from "@/lib/diff";
import { compactTokens, elapsedWords } from "@/lib/format";
import { groupLabel, mcpCall, streamingLabel, toolLabel, toolSummary } from "@/lib/tools";
import { isToolGroup, type WorkItem } from "@/lib/transcript";
import type { ToolResult } from "@/types/events";
import Reasoning from "./Reasoning";
import StreamingToolCall from "./StreamingToolCall";

const icons = {
  file_read: Files, file_edit: GitBranch, shell: SquareTerminal, search: Search,
  web: Globe, other: Wrench, mcp: Globe, subagent_spawn: MessageSquare,
};

const actions = {
  file_read: "Reading files", file_edit: "Editing", shell: "Running command", search: "Searching",
  web: "Browsing", other: "Working", mcp: "Calling tool", subagent_spawn: "Creating subagents",
};

export function StreamingActivity({ sessionId, expanded, tokens }: {
  sessionId: string; expanded: boolean; tokens: number;
}) {
  const block = useStreamingBlock(sessionId);
  if (block?.type === "tool_use" && block.name) {
    if (expanded) return <StreamingToolCall callId={block.callId} name={block.name} partialJson={block.text} />;
    const Icon = /edit|write|patch/i.test(block.name) ? GitBranch : /read/i.test(block.name) ? Files : SquareTerminal;
    return <div className="activity-line"><Icon/><span className="thread-shine">{streamingLabel(block.name)}</span></div>;
  }
  if (expanded && block?.type === "thinking" && block.text) {
    return <Reasoning text={block.text} encrypted={false} streaming />;
  }
  return <div className="activity-line"><Brain/><span className="thread-shine">Thinking</span>
    {tokens > 0 && <span className="opacity-60">{compactTokens(tokens)} tokens</span>}
  </div>;
}

export function ThreadActivityRow({ item, results, children }: {
  item: WorkItem; results: Map<string, ToolResult>; children?: ReactNode;
}) {
  const group = isToolGroup(item) ? item : null;
  const event = isToolGroup(item) ? item.calls[0] : item;
  const { payload } = event;
  const changes = useMemo(() => {
    let added = 0, removed = 0;
    for (const { payload: call } of group?.calls ?? [event]) {
      if (call.type !== "tool_call_started" || call.toolType !== "file_edit" || call.rawInput) continue;
      const sides = editSides(call.input);
      if (!sides) continue;
      const counts = countChanges(sides);
      added += counts.added;
      removed += counts.removed;
    }
    return { added, removed };
  }, [group, event]);
  if (payload.type !== "tool_call_started" && payload.type !== "reasoning") return children;
  const call = payload.type === "tool_call_started" ? payload : null;
  const result = call && results.get(call.callId);
  const pending = group ? group.calls.some(({ payload }) =>
    payload.type === "tool_call_started" && !results.has(payload.callId)) : !!call && !result;
  const thought = !call || call.title === "Thought";
  const Icon = thought ? Brain : icons[call.toolType];
  if (children) return <div className="flex min-h-8 items-start gap-2 py-1.5 pl-0.5">
    <Icon className="mt-1 size-[13px] shrink-0 text-muted-foreground"/>
    <div className="min-w-0 flex-1">{children}</div>
  </div>;
  const ms = group ? null : result?.durationMs;
  let label: string;
  if (thought) label = pending ? "Thinking" : ms ? "Thought for " + elapsedWords(ms) : "Thought";
  else if (group) label = groupLabel(group.name, group.targets, pending);
  else if (pending) label = actions[call.toolType];
  else if (call.toolType === "mcp") label = mcpCall(call.name, call.title).label;
  else label = call.title || [toolLabel(call.name, false), toolSummary(call.name, call.toolType, call.input)].filter(Boolean).join(" ");
  return <div className="activity-line">
    <Icon/>
    <span className={pending ? "thread-shine" : ""}>{label}</span>
    {result?.isError && <span className="text-destructive">Failed</span>}
    {!!changes.added && <span className="text-accent-add">+{changes.added}</span>}
    {!!changes.removed && <span className="text-destructive">−{changes.removed}</span>}
    {!thought && !result?.isError && ms != null && ms > 0 && ms < 1000 && <span className="opacity-60">{(ms / 1000).toFixed(1)}s</span>}
  </div>;
}
