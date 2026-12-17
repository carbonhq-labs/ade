import type { DotState } from "./marks/dotMotions";
import { useStreamingKind } from "@/hooks/useStreamingBlock";
import { useSessionDerived } from "@/lib/sessionStore";
import { ActivityDots, useMotion } from "./marks/ActivityDots";
import { activityOf } from "./marks/dotMotions";

export function ThreadActivity({ sessionId, state = "working", label, size = 11, paused, speed }: {
  sessionId?: string | null; state?: DotState; label?: string; size?: number; paused?: boolean; speed?: number;
}) {
  const activity = useSessionDerived(sessionId, activityOf);
  const stream = useStreamingKind(sessionId ?? null);
  const current = !sessionId || state !== "working" ? state : stream === "thinking" ? "reasoning" : activity;
  const motion = useMotion(current);
  return <ActivityDots state={current} {...{ motion, label, size, paused, speed }} />;
}

export function AtomProgress({ sessionId }: { sessionId: string }) {
  const activity = useSessionDerived(sessionId, activityOf);
  const stream = useStreamingKind(sessionId);
  const state = stream === "thinking" ? "reasoning" : activity;
  const label = state === "editing" ? "Editing" : stream === "tool" || state === "running" ? "Working" : "Thinking";
  return <span className="atom-progress" role="status">
    <span className="thread-shine">{label}</span>
    <ThreadActivity state={label === "Thinking" ? "reasoning" : state}/>
  </span>;
}
