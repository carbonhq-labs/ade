import { describe, expect, it } from "vitest";

import { cardSummary, clock, laneOf, laneSteps } from "@/lib/subagentCard";
import { buildTranscript, isToolGroup, segmentWork } from "@/lib/transcript";
import type { AgentEvent, AgentEventPayload } from "@/types/events";

function event(seq: number, payload: AgentEventPayload, extra: Partial<AgentEvent> = {}): AgentEvent {
  return {
    id: `e-${seq}`, sessionId: "s", harness: "claude_code", seq,
    ts: new Date(Date.UTC(2026, 11, 5, 0, 0, seq)).toISOString(), turnId: null, subagent: null, payload, ...extra,
  } as AgentEvent;
}

const prompt = (seq: number) => event(seq, { type: "user_message", text: "go", images: [], queued: false } as unknown as AgentEventPayload);
const spawn = (seq: number, callId: string, description = callId) => event(seq, {
  type: "tool_call_started", callId, name: "Task", toolType: "subagent_spawn", title: null,
  input: { description }, rawInput: null,
} as AgentEventPayload);
const bash = (seq: number, callId: string) => event(seq, {
  type: "tool_call_started", callId, name: "Bash", toolType: "shell", title: null, input: { command: "ls" }, rawInput: null,
} as AgentEventPayload);
const text = (seq: number) => event(seq, { type: "assistant_text", text: "hm" } as AgentEventPayload);
const answered = (seq: number, callId: string, isError = false) => event(seq, {
  type: "tool_call_completed", callId, result: { text: "", isError, structured: null, exitCode: null, durationMs: null, images: [] },
} as AgentEventPayload);
const inRun = (seq: number, callId: string, payload: AgentEventPayload) => event(seq, payload, { subagent: { id: callId, label: null } });
const started = (seq: number, callId: string) =>
  inRun(seq, callId, { type: "subagent_started", agentId: `t-${callId}`, label: "Explore", description: `Do ${callId}`, prompt: null } as AgentEventPayload);
const finished = (seq: number, callId: string, status = "completed") =>
  inRun(seq, callId, { type: "subagent_completed", agentId: `t-${callId}`, status, summary: null, usage: null } as AgentEventPayload);
const todos = (seq: number, callId: string, statuses: string[]) => inRun(seq, callId, {
  type: "tool_call_started", callId: `${callId}-todo-${seq}`, name: "TodoWrite", toolType: "other", title: null,
  input: { todos: statuses.map((status, i) => ({ content: `step ${i}`, status, activeForm: `step ${i}` })) }, rawInput: null,
} as AgentEventPayload);

function lanes(events: AgentEvent[], live = true) {
  const t = buildTranscript(events, live);
  const card = t.turns[0].work.find((item) => isToolGroup(item) && item.agents);
  if (!card || !isToolGroup(card)) return [];
  return card.calls.map((call) => {
    const id = call.payload.type === "tool_call_started" ? call.payload.callId : "";
    return laneOf(call, t.subagentById.get(id), t.resultByCallId.get(id));
  });
}

describe("the subagent card's grouping", () => {
  it("puts back-to-back spawns in one card", () => {
    const t = buildTranscript([prompt(0), spawn(1, "a"), spawn(2, "b"), started(3, "a"), spawn(4, "c")], true);
    const cards = t.turns[0].work.filter((item) => isToolGroup(item) && item.agents);
    expect(cards).toHaveLength(1);
    expect(isToolGroup(cards[0]) && cards[0].calls).toHaveLength(3);
  });

  it("draws a card for a lone spawn", () => {
    const t = buildTranscript([prompt(0), spawn(1, "a")], true);
    expect(t.turns[0].work.filter((item) => isToolGroup(item) && item.agents)).toHaveLength(1);
  });

  it("starts a second card after the agent says something", () => {
    const t = buildTranscript([prompt(0), spawn(1, "a"), text(2), spawn(3, "b")], true);
    expect(t.turns[0].work.filter((item) => isToolGroup(item) && item.agents)).toHaveLength(2);
  });

  it("leaves shell calls and fx spawns out", () => {
    const fx = { ...spawn(2, "f"), harness: "fx" } as AgentEvent;
    const t = buildTranscript([prompt(0), bash(1, "s"), fx], true);
    expect(t.turns[0].work.some((item) => isToolGroup(item) && item.agents)).toBe(false);
  });

  it("leaves Codex's other agent calls out", () => {
    const base = spawn(1, "x");
    const sendInput = { ...base, harness: "codex", payload: { ...base.payload, name: "send_input" } } as AgentEvent;
    const t = buildTranscript([prompt(0), sendInput], true);
    expect(t.turns[0].work.some((item) => isToolGroup(item) && item.agents)).toBe(false);
  });

  /// A background spawn answers at launch, so nothing else would hold the
  /// stretch open while its agents still work.
  it("stays on screen when its stretch folds", () => {
    const t = buildTranscript([prompt(0), bash(1, "s1"), text(2), spawn(3, "a"), answered(4, "a"), text(5)], true);
    const trailing = segmentWork(t.turns[0]).map((seg) => seg.trailing);
    expect(trailing.some((item) => item && isToolGroup(item) && item.agents)).toBe(true);
  });
});

describe("a lane", () => {
  /// Its call answered at launch and its child died before reporting back.
  it("reads as stopped when a background run never reported back", () => {
    const lane = lanes([prompt(0), spawn(1, "a"), started(2, "a"), answered(3, "a"),
      todos(4, "a", ["completed", "in_progress", "pending"])], false)[0];
    expect(lane.state).toBe("stopped");
    expect(laneSteps(lane)).toEqual([1, 3]);
  });

  it("treats any status but completed as not a success", () => {
    const lane = lanes([prompt(0), spawn(1, "a"), started(2, "a"), finished(3, "a", "cancelled"), answered(4, "a")])[0];
    expect(lane.state).toBe("stopped");
  });

  it("keeps the error of a spawn refused before it started", () => {
    const refused = event(2, {
      type: "tool_call_completed", callId: "a",
      result: { text: "Agent type 'nope' not found.\nAvailable: Explore", isError: true, structured: null, exitCode: null, durationMs: null, images: [] },
    } as AgentEventPayload);
    const lane = lanes([prompt(0), spawn(1, "a"), refused])[0];
    expect(lane).toMatchObject({ state: "failed", hasRun: false, error: "Agent type 'nope' not found.\nAvailable: Explore" });
    expect(cardSummary([lane], 0).title).toBe("1 agent failed");
  });

  it("is starting until the harness reports the run", () => {
    expect(lanes([prompt(0), spawn(1, "a", "Find readers")])[0]).toMatchObject({ state: "starting", name: "Find readers" });
  });

  it("works, then reads its own completion status", () => {
    expect(lanes([prompt(0), spawn(1, "a"), started(2, "a")])[0]).toMatchObject({ state: "working", taskId: "t-a" });
    const ended = lanes([prompt(0), spawn(1, "a"), spawn(2, "b"), started(3, "a"), started(4, "b"),
      finished(5, "a", "stopped"), answered(6, "a"), finished(7, "b", "failed"), answered(8, "b", true)]);
    expect(ended.map((lane) => lane.state)).toEqual(["stopped", "failed"]);
    expect(ended.every((lane) => lane.taskId === null)).toBe(true);
  });

  it("reads as stopped when its session ended with the call open", () => {
    expect(lanes([prompt(0), spawn(1, "a"), started(2, "a")], false)[0].state).toBe("stopped");
  });

  it("counts its todo list, and fills it once the agent finished", () => {
    const working = lanes([prompt(0), spawn(1, "a"), started(2, "a"), todos(3, "a", ["completed", "in_progress", "pending"])]);
    expect(laneSteps(working[0])).toEqual([1, 3]);
    const done = lanes([prompt(0), spawn(1, "a"), started(2, "a"), todos(3, "a", ["completed", "in_progress", "pending"]),
      finished(4, "a"), answered(5, "a")]);
    expect(laneSteps(done[0])).toEqual([3, 3]);
  });
});

describe("the card's header", () => {
  it("sums steps and stops the clock at the last agent's end", () => {
    const all = lanes([prompt(0), spawn(1, "a"), spawn(2, "b"), started(3, "a"), started(4, "b"),
      finished(10, "a"), answered(11, "a"), finished(20, "b"), answered(21, "b")]);
    const summary = cardSummary(all, Date.now());
    expect(summary).toMatchObject({ live: 0, succeeded: true, title: "2 agents finished", steps: "2 of 2 steps" });
    expect(summary.elapsed).toBe(19_000);
  });

  it("says stopped only when every agent was", () => {
    const one = lanes([prompt(0), spawn(1, "a"), started(2, "a"), finished(3, "a", "stopped"), answered(4, "a")]);
    expect(cardSummary(one, 0)).toMatchObject({ title: "1 agent stopped", succeeded: false });
  });

  it("formats the clock like a stopwatch", () => {
    expect(clock(65_000)).toBe("1:05");
    expect(clock(3_725_000)).toBe("1:02:05");
  });
});
