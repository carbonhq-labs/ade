import { expect, it } from "vitest";

import type { AgentEventPayload } from "@/types/events";
import { atomActivity, RESTING } from "./activity";
import { atomPresence } from "./types";

it("shows Working for fx calls that arrive without streaming a tool block", () => {
  const request = { type: "model_request_started" } as const;
  const start = (callId: string): AgentEventPayload => ({
    type: "tool_call_started", callId, name: "Bash", toolType: "shell", input: {}, rawInput: null, title: null,
  });
  const finish = (callId: string): AgentEventPayload => ({
    type: "tool_call_completed", callId,
    result: { text: "", images: [], isError: false, structured: null, exitCode: 0, durationMs: null },
  });
  const events = [request, start("a"), start("b"), finish("a"), request, finish("b"), request];
  let activity = RESTING;
  const poses = events.map(event => {
    activity = atomActivity(activity, event);
    return atomPresence("in_progress", activity.thinking, false, []);
  });
  expect(poses).toEqual(["thinking", "working", "working", "working", "working", "working", "thinking"]);
});

it("changes pose when the agent switches between reasoning and streaming its reply", () => {
  const block = { index: 0, messageId: "reply" };
  const thinking = atomActivity(RESTING, { type: "delta", delta: "block_start", block, blockType: { type: "thinking" } });
  expect(thinking.thinking).toBe(true);
  expect(atomActivity(thinking, { type: "delta", delta: "block_start", block, blockType: { type: "text" } })).toBe(RESTING);
});
