import type { MarkState } from "@/components/Orb";
import type { AgentEvent } from "@/types/events";

export type DotState = MarkState | "reading" | "editing" | "running";
export type Motion = { name: string; ms: number; frames: number[][]; fade?: true };

// Cell numbers run left to right across each row of the 4 × 4 grid.
const cells = Array.from({ length: 16 }, (_, i) => i);
const rim = [0, 1, 2, 3, 7, 11, 15, 14, 13, 12, 8, 4];
const core = [5, 6, 10, 9];
const corners = [0, 3, 15, 12];
const row = (r: number) => [0, 1, 2, 3].map(c => 4 * r + c);
const column = (c: number) => [0, 4, 8, 12].map(i => i + c);
const sweep = [0, 1, 2, 3, 2, 1];
const trail = (path: number[], length: number) =>
  path.map((_, i) => [...path, ...path].slice(i, i + length));
const bounce = (frames: number[][]) => [...frames, ...frames.slice(1, -1).reverse()];
const motion = <Name extends string>(name: Name, ms: number, frames: number[][]) => ({ name, ms, frames });
const fade = <Name extends string>(name: Name, ms: number, path: (number | number[])[]) =>
  ({ ...motion(name, ms, path.map(step => typeof step === "number" ? [step] : step)), fade: true as const });

export const motions = {
  working: [
    motion("Diagonal", 1200, trail(cells.map(i => (12 + 13 * i) % 16), 4)),
    motion("Orbit", 1080, trail(rim, 4)),
    motion("Wave", 1040, sweep.map((_, t) => [0, 1, 2, 3].map(c => c + 4 * sweep[(t + c) % 6]))),
    fade("Original", 1200, cells.map(i => (i * 3) % 16)),
  ],
  reasoning: [
    motion("Ripple", 1680, bounce([core, [1, 2, 4, 7, 8, 11, 13, 14], corners])),
    motion("Spiral", 1920, trail([...rim, ...core], 5)),
    motion("Pairs", 1560, rim.map((i, t) => [i, 15 - i, core[Math.floor(t / 3)], core[(Math.floor(t / 3) + 2) % 4]])),
    fade("Helix", 1600, [[0, 3], [4, 7], [5, 6], [9, 10], [8, 11], [12, 15], [13, 14], [9, 10], [5, 6], [1, 2]]),
  ],
  searching: [
    motion("Scan", 960, sweep.map(column)),
    motion("Radar", 1320, rim.map((i, t) => [i, 15 - i, core[Math.floor((t + 1) / 3) % 4]])),
    motion("Sweep", 1440, trail([0, 1, 2, 3, 7, 6, 5, 4, 8, 9, 10, 11, 15, 14, 13, 12], 3)),
    fade("Beacon", 1320, rim.map((cell, i) => [core[Math.floor((i + 1) / 3) % 4], cell])),
  ],
  reading: [
    motion("Lines", 1000, [0, 1, 2, 3].map(row)),
    motion("Underline", 1520, [0, 2].flatMap(r => [1, 2, 3, 4].map(n => [...row(r), ...row(r + 1).slice(0, n)]))),
    motion("Pages", 1480, [column(0), [...column(0), ...column(1)], column(1), column(2), [...column(2), ...column(3)], column(3)]),
    fade("Flow", 1600, cells),
  ],
  editing: [
    motion("Type", 1400, [1, 2, 3, 4, 5, 6, 7, 8, 8, 8].map(n => cells.slice(4, 4 + n))),
    motion("Cursor", 1080, [0, 1, 2, 3, 3, 3].map(c => [...row(1).slice(0, c), ...column(c)])),
    motion("Stroke", 1260, bounce([[12], [12, 9], [12, 9, 6], [12, 9, 6, 3], [9, 6, 3], [6, 3], [3]])),
    fade("Pen", 1440, [0, 1, 2, 3, 6, 5, 4, 8, 9, 10, 11, 14, 13, 12]),
  ],
  running: [
    motion("Prompt", 940, [0, 1, 2, 1].map(c => [c, c + 5, c + 9, c + 12])),
    motion("Meter", 880, [[1, 3, 4, 2], [2, 4, 2, 1], [3, 2, 1, 3], [4, 1, 3, 2], [2, 2, 4, 1]]
      .map(heights => heights.flatMap((h, c) => column(c).slice(-h)))),
    motion("Tracks", 920, [0, 1, 2, 3].map(c => [4 + c, 4 + (c + 1) % 4, 11 - c, 11 - (c + 1) % 4])),
    fade("Relay", 960, [4, 5, 6, 7, 11, 10, 9, 8]),
  ],
  background: [
    motion("Drift", 2640, rim.map((i, t) => [i, rim[(t + 1) % 12], 15 - i, 15 - rim[(t + 1) % 12]])),
    motion("Tide", 2400, sweep.map((_, t) => [0, 1, 2, 3].map(c => c + 4 * (sweep[(t + c) % 6] > 1 ? 2 : 3)))),
    motion("Satellite", 2760, rim.map(i => [...core, i])),
    fade("Halo", 2400, rim),
  ],
  waiting: [
    motion("Ellipsis", 1920, [[4], [4, 5], [4, 5, 6], row(1), row(1), row(1)]),
    motion("Pendulum", 2100, sweep.map(c => [1, 2, 4 + (c < 2 ? 1 : 2), (c === 0 || c === 3 ? 8 : 12) + c])),
    motion("Hourglass", 2080, [0, 1, 2, 3].map(n => [...row(0).slice(n), 5, 10, ...row(3).slice(0, n)])),
    fade("Swing", 2080, [4, 8, 13, 14, 11, 7, 11, 14, 13, 8]),
  ],
  retrying: [
    motion("Rewind", 1120, [3, 2, 1, 0, 0, 0].map(c => [c + 4, c + 8, (c + 1) % 4, 12 + (c + 1) % 4])),
    motion("Loop", 1440, trail([...rim].reverse(), 7)),
    motion("Rebound", 1380, [0, 1, 2, 3, 2, 1, 2, 3, 2, 1].map(c => [4 + c, 8 + c, 3, 15])),
    fade("Backspin", 1260, [6, 2, 1, 4, 8, 13, 14, 11, 7, 3, 6, 5]),
  ],
  compacting: [
    motion("Gather", 1320, [corners, [1, 7, 14, 8], core, core, core]),
    motion("Fold", 1560, [[...column(0), ...column(3)], [...column(1), ...column(2)], core, core]),
    motion("Stack", 1280, [[...row(0), ...row(3)], [...row(1), ...row(2)], row(2), row(2)]),
    fade("Funnel", 1600, [...rim, ...core]),
  ],
  idle: [
    motion("Rest", 4200, [core, core, core, core, [5, 10], core]),
    motion("Blink", 3600, [[4, 7, 8, 11], [4, 7, 8, 11], [4, 7, 8, 11], [8, 11], [4, 7, 8, 11]]),
    motion("Float", 4000, [[5, 6], [5, 6], [9, 10], [9, 10]]),
    fade("Ember", 4200, [5, 5, 6, 6, 10, 10, 9, 9]),
  ],
} satisfies Record<DotState, [Motion, Motion, Motion, Motion]>;

export const defaultMotions = {
  working: "Original",
  reasoning: "Helix",
  searching: "Beacon",
  reading: "Flow",
  editing: "Pen",
  running: "Relay",
  background: "Halo",
  waiting: "Swing",
  retrying: "Backspin",
  compacting: "Funnel",
  idle: "Ember",
} satisfies { [S in DotState]: (typeof motions)[S][number]["name"] };

export function activityOf(events: readonly AgentEvent[]): DotState {
  for (let i = events.length - 1; i >= 0; i--) {
    const { payload, subagent } = events[i];
    if (subagent || payload.type === "usage_update" || payload.type === "file_edits") continue;
    switch (payload.type) {
      case "api_retry": return "retrying";
      case "context_compaction_started": return "compacting";
      case "questions_asked":
      case "permission_requested": return "waiting";
      case "reasoning": return "reasoning";
      case "background_tasks_changed": return payload.tasks.length ? "background" : "working";
      case "tool_call_started":
        if (payload.title === "Thought") return "reasoning";
        switch (payload.toolType) {
          case "search":
          case "web": return "searching";
          case "file_read": return "reading";
          case "file_edit": return "editing";
          case "shell": return "running";
          case "subagent_spawn": return "background";
          default: return "working";
        }
      default: return "working";
    }
  }
  return "working";
}
