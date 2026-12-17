import { expect, it } from "vitest";
import type { ToolType } from "@/types/events";
import { chatEvent } from "../threadChats";
import { activityOf, motions } from "@/components/workspace/marks/dotMotions";

it("keeps every motion distinct and at least one dot lit in every frame", () => {
  const seen = new Set<string>();
  for (const variants of Object.values(motions)) {
    expect(new Set(variants.map(m => m.name)).size).toBe(4);
    for (const { frames } of variants) {
      const masks = frames.map(frame => {
        expect(frame.length).toBeGreaterThan(0);
        expect(new Set(frame).size).toBe(frame.length);
        expect(frame.every(i => Number.isInteger(i) && i >= 0 && i < 16)).toBe(true);
        return frame.reduce((mask, i) => mask | (1 << i), 0);
      });
      expect(new Set(masks).size).toBeGreaterThan(1);
      expect(seen.has(masks.join())).toBe(false);
      seen.add(masks.join());
    }
  }
});

it("keeps the original stagger and overlaps successive pulses in each fading option", () => {
  const original = motions.working[3];
  expect(original.ms).toBe(1200);
  original.frames.forEach(([cell], i) => {
    expect(((16 - i) % 16) * original.ms / 16).toBe(((cell * 5) % 16) * 75);
  });
  for (const variants of Object.values(motions)) {
    const trail = variants[3];
    expect(trail.fade).toBe(true);
    expect(trail.frames.length).toBeGreaterThan(4);
  }
});

const thread = { sessionId: "demo", harness: "codex" } as const;
function step(toolType: ToolType, title: string | null = null) {
  return chatEvent(thread, 1, { type: "tool_call_started", name: toolType, callId: "call",
    toolType, title, input: {}, rawInput: null });
}

it("tracks the current activity of the main thread during playback", () => {
  expect(activityOf([])).toBe("working");
  expect(activityOf([step("other", "Thought")])).toBe("reasoning");
  expect(activityOf([step("file_read")])).toBe("reading");
  expect(activityOf([step("search")])).toBe("searching");
  expect(activityOf([step("shell")])).toBe("running");
  expect(activityOf([step("subagent_spawn")])).toBe("background");
  const child = { ...step("shell"), subagent: { id: "review", label: "Review" } };
  expect(activityOf([step("file_read"), step("file_edit"), child])).toBe("editing");
});
