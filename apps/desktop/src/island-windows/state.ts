import type { AgentEvent, SessionIndexItem } from "@/types/events";

export type Row = SessionIndexItem & { server: string };
export type Ask = { server: string; event: AgentEvent };
export type Live = { asks: AgentEvent[]; tasks?: AgentEvent[]; secrets?: { sessionId: string; state: string }[] };

export const rowKey = (server: string, id: string) => `${server}/${id}`;
export const askKey = ({ server, event }: Ask) => `${rowKey(server, event.sessionId)}/${"requestId" in event.payload ? event.payload.requestId : event.id}`;

export function mergeEvents(saved: AgentEvent[], incoming: AgentEvent[]): AgentEvent[] {
  const events = new Map(saved.map(event => [event.id, event]));
  for (const event of incoming) if (event.payload.type !== "delta") events.set(event.id, event);
  return [...events.values()].sort((a, b) => a.seq - b.seq);
}

export function updateAsks(asks: Ask[], server: string, event: AgentEvent): Ask[] {
  const payload = event.payload;
  if (payload.type === "permission_requested" || payload.type === "questions_asked") {
    const ask = { server, event };
    return [...asks.filter(row => askKey(row) !== askKey(ask)), ask];
  }
  if (payload.type === "permission_decided") {
    return asks.filter(row => row.server !== server || row.event.sessionId !== event.sessionId ||
      !("requestId" in row.event.payload) || row.event.payload.requestId !== payload.requestId);
  }
  return asks;
}

/// A reconnect snapshot replaces one server alone; pending cards on other machines stay available.
export function replaceLive(asks: Ask[], server: string, live: Live): Ask[] {
  return [...asks.filter(row => row.server !== server), ...live.asks.map(event => ({ server, event }))];
}

export function transcriptText(event: AgentEvent): { label: string; text: string } | null {
  if (event.subagent) return null;
  const payload = event.payload;
  switch (payload.type) {
    case "user_message": return { label: "You", text: payload.text };
    case "assistant_text": return { label: "Carbon", text: payload.text };
    case "reasoning": return payload.encrypted ? null : { label: "Thinking", text: payload.text };
    case "tool_call_started": return { label: payload.name, text: payload.rawInput ?? JSON.stringify(payload.input, null, 2) };
    case "tool_call_completed": return { label: "Tool result", text: JSON.stringify(payload.result, null, 2) };
    case "notice": return { label: "Notice", text: payload.text };
    case "error": return { label: "Error", text: payload.message };
    default: return null;
  }
}
