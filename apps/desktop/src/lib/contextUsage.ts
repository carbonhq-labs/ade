import type { AgentEvent } from "@/types/events";
import { activeMessageEvents } from "./messageEdit";

/// How full the model's context is, or `null` before any turn has reported it.
/// Derived from the log rather than tracked, because both things that move it
/// are already persisted there — a turn's own occupancy, and what a compaction
/// left behind.
///
/// The two counts are collected independently because they arrive on different
/// events: a compaction reports what it kept but not how large the window is,
/// and the turn before it does the reverse. Not gated on `busy` — occupancy is
/// a fact about the conversation, not about a live run, so a settled session's
/// last reading is still the right one.
export function contextUsageOf(all: AgentEvent[]): { used: number; max: number } | null {
  let used: number | null = null;
  let usedSettled = false;
  let max: number | null = null;
  const events = activeMessageEvents(all);

  for (let i = events.length - 1; i >= 0 && !(usedSettled && max !== null); i--) {
    const p = events[i].payload;

    if (p.type === "context_compacted") {
      // Settles `used` whether or not it carried a count. Everything before it
      // left the window, so an earlier turn's figure isn't a fallback here —
      // it's the wrong answer, and a high one.
      if (!usedSettled) {
        used = p.postTokens;
        usedSettled = true;
      }
    } else if (p.type === "turn_completed" && p.usage?.contextWindow) {
      const w = p.usage.contextWindow;
      if (!usedSettled) {
        used = w.usedTokens;
        usedSettled = true;
      }
      max ??= w.maxTokens;
    }
  }

  return used !== null && max !== null ? { used, max } : null;
}
