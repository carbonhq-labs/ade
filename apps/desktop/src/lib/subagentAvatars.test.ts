import { describe, expect, it } from "vitest";

import {
  GRID, HALFTONE_SHAPES, MAX_RADIUS, SUBAGENT_COLORS, paintDots, runAvatarState, streamsSubagent, subagentAvatar,
  type SubagentAvatarState,
} from "@/lib/subagentAvatars";
import { buildTranscript } from "@/lib/transcript";
import type { AgentEvent } from "@/types/events";

const dots = (...args: Parameters<typeof paintDots> extends [infer A, infer S, infer T, infer X, ...unknown[]] ? [A, S, T, X] : never) => {
  const out = new Float32Array(GRID * GRID);
  const moving = paintDots(...args, out);
  return { out, moving, ink: out.reduce((sum, r) => sum + r * r, 0) };
};
const STATES: SubagentAvatarState[] = ["starting", "working", "done", "failed", "stopped"];

describe("subagent avatars", () => {
  it("ships distinct shapes and colours whose dots stay inside their cells in every state", () => {
    expect(new Set(HALFTONE_SHAPES.map(({ id }) => id)).size).toBe(HALFTONE_SHAPES.length);
    expect(new Set(SUBAGENT_COLORS).size).toBe(SUBAGENT_COLORS.length);
    for (const [index, shape] of HALFTONE_SHAPES.entries()) {
      const avatar = { shape, index, color: "#000", phase: index / HALFTONE_SHAPES.length };
      for (const state of STATES)
        for (const t of [0, 0.4, 1.1, 2.7, 9.3]) {
          const { out } = dots(avatar, state, t, null);
          for (const r of out) {
            expect(Number.isFinite(r), `${shape.id} ${state}`).toBe(true);
            expect(r).toBeGreaterThanOrEqual(0);
            expect(r).toBeLessThanOrEqual(MAX_RADIUS);
          }
        }
      // A shape with no ink, or one filling the whole grid, reads as no shape at all.
      const coverage = dots(avatar, "done", 0, null).ink / (GRID * GRID * MAX_RADIUS ** 2);
      expect(coverage, shape.id).toBeGreaterThan(0.2);
      expect(coverage, shape.id).toBeLessThan(0.7);
    }
  });

  it("keeps a face for a seed, picked from the hash's high bits", () => {
    const seen = new Set(Array.from({ length: 400 }, (_, i) => subagentAvatar(`toolu_${i}`).shape.id));
    expect(seen.size).toBe(HALFTONE_SHAPES.length);
    expect(subagentAvatar("toolu_01AvatarRegression")).toEqual(subagentAvatar("toolu_01AvatarRegression"));
  });

  it("morphs while working, holds still once settled, and settles each state on its own face", () => {
    const avatar = subagentAvatar("toolu_01AvatarRegression");
    expect(dots(avatar, "working", 3, null).moving).toBe(true);
    expect(dots(avatar, "starting", 3, null).moving).toBe(true);
    for (const state of ["done", "failed", "stopped"] as const) expect(dots(avatar, state, 3, null).moving).toBe(false);

    // Working passes through other shapes rather than pulsing one.
    const frames = Array.from({ length: 24 }, (_, i) => dots(avatar, "working", i * 0.25, null).out.join());
    expect(new Set(frames).size).toBeGreaterThan(8);

    const done = dots(avatar, "done", 0, null).out.join();
    expect(dots(avatar, "failed", 0, null).out.join()).not.toBe(done);
    expect(dots(avatar, "stopped", 0, null).out.join()).not.toBe(done);
    expect(dots(avatar, "starting", 0, null).ink).toBeLessThan(dots(avatar, "done", 0, null).ink);
  });

  it("morphs out of the old state on a change and lands exactly on the new one", () => {
    const avatar = subagentAvatar("toolu_01AvatarRegression");
    const transition = { from: "working" as const, at: 10 };
    const start = dots(avatar, "done", 10, transition);
    expect(start.out.join()).toBe(dots(avatar, "working", 10, null).out.join());
    expect(start.moving).toBe(true);
    const end = dots(avatar, "done", 11, transition);
    expect(end.out.join()).toBe(dots(avatar, "done", 0, null).out.join());
    expect(end.moving).toBe(false);
    // A failure shakes after landing, then rests.
    expect(dots(avatar, "failed", 10.7, transition).moving).toBe(true);
    expect(dots(avatar, "failed", 12, transition).moving).toBe(false);
  });

  it("draws one still face under reduced motion", () => {
    const avatar = subagentAvatar("toolu_01AvatarRegression");
    const out = new Float32Array(GRID * GRID);
    expect(paintDots(avatar, "working", 3, { from: "starting", at: 2.9 }, out, true)).toBe(false);
    expect(out.join()).toBe(dots(avatar, "done", 0, null).out.join());
  });

  it("reads a run's state from whether it finished and how", () => {
    expect(runAvatarState({ done: false, outcome: null })).toBe("working");
    expect(runAvatarState({ done: false, outcome: null }, false)).toBe("stopped");
    expect(runAvatarState({ done: true, outcome: null })).toBe("done");
    expect(runAvatarState({ done: true, outcome: "completed" })).toBe("done");
    expect(runAvatarState({ done: true, outcome: "failed" })).toBe("failed");
    expect(runAvatarState({ done: true, outcome: "stopped" })).toBe("stopped");
  });

  it("keeps the streamed call's identity through lifecycle ids, completion and replay", () => {
    const callId = "toolu_01AvatarRegression";
    const payload = { type: "tool_call_started", callId, name: "Agent", toolType: "subagent_spawn",
      title: null, input: { description: "Review layout" }, rawInput: null };
    const spawn = { id: "e1", sessionId: "s", harness: "claude_code", seq: 1,
      ts: "2026-11-13T00:00:00Z", turnId: null, subagent: null, raw: null, payload } as AgentEvent;
    const started = { ...spawn, id: "e2", seq: 2, subagent: { id: callId, label: "Reviewer" },
      payload: { type: "subagent_started", agentId: "harness-task-123", description: "Review layout" } } as AgentEvent;
    const finished = { ...started, id: "e3", seq: 3,
      payload: { type: "subagent_completed", agentId: "harness-task-123", summary: "Done", usage: null } } as AgentEvent;
    const preview = subagentAvatar(callId);
    for (const events of [[spawn, started], [spawn, started, finished]]) {
      const run = buildTranscript(JSON.parse(JSON.stringify(events)), true).subagents[0];
      expect(subagentAvatar(run.id)).toEqual(preview);
      expect(run.id).not.toBe(run.taskId);
    }
  });

  it("recognizes spawn previews across harnesses without decorating other task tools", () => {
    for (const name of ["Task", "Agent", "spawn_agent", "spawn_subagent", "subagent"]) {
      expect(streamsSubagent(name), name).toBe(true);
    }
    for (const name of ["TaskOutput", "TodoWrite", "stop_task", "get_command_or_subagent_output", "Bash"]) {
      expect(streamsSubagent(name), name).toBe(false);
    }
  });
});
