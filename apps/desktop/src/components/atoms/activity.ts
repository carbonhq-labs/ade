import type { AgentEventPayload } from "@/types/events";

export type AtomActivity = { thinking: boolean; tools: readonly string[] };
export const RESTING: AtomActivity = { thinking: false, tools: [] };
const THINKING: AtomActivity = { thinking: true, tools: [] };

/** A model request can begin while another parallel tool is still running. */
export function atomActivity(current: AtomActivity, p: AgentEventPayload): AtomActivity {
  switch (p.type) {
    case "turn_completed":
      return RESTING;
    case "turn_started":
      return THINKING;
    case "model_request_started":
    case "user_message":
      return current.tools.length ? current : THINKING;
    case "tool_call_started":
      return current.tools.includes(p.callId) ? current : { thinking: false, tools: [...current.tools, p.callId] };
    case "tool_call_completed": {
      if (!current.tools.includes(p.callId)) return current;
      const tools = current.tools.filter(id => id !== p.callId);
      return tools.length ? { thinking: false, tools } : RESTING;
    }
    case "delta":
      if (p.delta !== "block_start" || current.tools.length) return current;
      return p.blockType.type === "thinking" ? THINKING : RESTING;
    case "assistant_text":
      return current.tools.length ? current : RESTING;
    default:
      return current;
  }
}
