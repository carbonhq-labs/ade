import { avatarSeed } from "@/lib/avatarSeed";
import type { SubagentRun } from "@/lib/transcript";

/// Subagent avatars: a halftone grid of dots whose sizes follow a shape.
///
/// Pure: `paintDots` turns a state and a time into dot radii, and the canvas in
/// [SubagentAvatar](../components/SubagentAvatar.tsx) draws them. Every shape is
/// a signed distance field, so a morph is a blend of two fields and any shape
/// can turn into any other.

export type SubagentAvatarState = "starting" | "working" | "done" | "failed" | "stopped";

/// Negative inside, in a box running -1..1 on both axes, y down.
type Sdf = (x: number, y: number) => number;

/// Dots per side.
export const GRID = 9;
const CELL = 2 / GRID;
/// The widest dot leaves a sliver between neighbours, or a filled shape reads as a blob.
export const MAX_RADIUS = CELL * 0.46;
/// How far either side of an edge the dots shrink: about one cell, so the
/// outline steps down in size the way a printed halftone does.
const FALLOFF = CELL * 1.1;
const TAU = Math.PI * 2;

const length = (x: number, y: number) => Math.hypot(x, y);
const rotate = (x: number, y: number, a: number): [number, number] =>
  [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2);

const box = (hx: number, hy: number, round = 0): Sdf => (x, y) => {
  const dx = Math.abs(x) - hx + round, dy = Math.abs(y) - hy + round;
  return length(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - round;
};
const circle = (r: number, cx = 0, cy = 0): Sdf => (x, y) => length(x - cx, y - cy) - r;
const turned = (sdf: Sdf, a: number): Sdf => (x, y) => sdf(...rotate(x, y, -a));
const moved = (sdf: Sdf, dx: number, dy: number): Sdf => (x, y) => sdf(x - dx, y - dy);
const union = (...list: Sdf[]): Sdf => (x, y) => Math.min(...list.map((f) => f(x, y)));
/// A radius per angle, close enough to a distance for a halftone this coarse.
const polar = (radius: (theta: number) => number): Sdf => (x, y) => length(x, y) - radius(Math.atan2(y, x));

/// A regular polygon with `sides` corners on a circle of radius `r`, one corner up.
/// The farthest edge plane is exact inside and a little short past a corner,
/// which at this grid only softens the corners.
function polygon(sides: number, r: number): Sdf {
  const apothem = r * Math.cos(Math.PI / sides);
  const normals = Array.from({ length: sides }, (_, i) => {
    const a = -Math.PI / 2 + Math.PI / sides + (i * TAU) / sides;
    return [Math.cos(a), Math.sin(a)] as const;
  });
  return (x, y) => Math.max(...normals.map(([nx, ny]) => x * nx + y * ny)) - apothem;
}

/// A five-point star, its inner corners at `inner` of the outer radius.
function star(r: number, inner: number): Sdf {
  const points = Array.from({ length: 10 }, (_, i) => {
    const a = (i / 10) * TAU - Math.PI / 2;
    const k = i % 2 ? r * inner : r;
    return [k * Math.cos(a), k * Math.sin(a)] as const;
  });
  return (x, y) => {
    let d = Infinity, inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [ax, ay] = points[j], [bx, by] = points[i];
      const ex = bx - ax, ey = by - ay;
      const h = clamp(((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey), 0, 1);
      d = Math.min(d, length(x - ax - ex * h, y - ay - ey * h));
      if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
    }
    return inside ? -d : d;
  };
}

export interface HalftoneShape { id: string; sdf: Sdf }

// A subagent's shape is picked by this list's order and length: a reorder, an
// addition or a removal re-faces existing subagents.
export const HALFTONE_SHAPES: readonly HalftoneShape[] = [
  { id: "circle", sdf: circle(0.8) },
  { id: "ring", sdf: (x, y) => Math.abs(length(x, y) - 0.58) - 0.24 },
  { id: "square", sdf: box(0.6, 0.6, 0.1) },
  { id: "diamond", sdf: turned(box(0.62, 0.62, 0.08), Math.PI / 4) },
  { id: "triangle", sdf: moved(polygon(3, 0.92), 0, 0.14) },
  { id: "plus", sdf: union(box(0.82, 0.27, 0.06), box(0.27, 0.82, 0.06)) },
  { id: "hexagon", sdf: polygon(6, 0.84) },
  { id: "star", sdf: moved(star(0.95, 0.48), 0, 0.05) },
  { id: "blob", sdf: polar((t) => 0.66 + 0.14 * Math.sin(3 * t + 0.6)) },
  { id: "pill", sdf: turned((x, y) => length(Math.max(Math.abs(x) - 0.42, 0), y) - 0.36, -Math.PI / 4) },
  { id: "crescent", sdf: (x, y) => Math.max(circle(0.8)(x, y), -circle(0.62, 0.4, -0.28)(x, y)) },
  { id: "quad", sdf: union(...[-1, 1].flatMap((sx) => [-1, 1].map((sy) => circle(0.36, sx * 0.44, sy * 0.44)))) },
];

const CROSS = turned(union(box(0.86, 0.22, 0.06), box(0.22, 0.86, 0.06)), Math.PI / 4);
const DASH = box(0.72, 0.16, 0.12);

// Changing this list re-colours subagents, as changing the shapes re-faces them.
export const SUBAGENT_COLORS: readonly string[] = [
  "#f5a800", "#8b5cf6", "#f97316", "#a3bc14", "#159de0", "#14b875", "#e83f91", "#c78925",
  "#a64ce6", "#e5b500", "#ef4d4d", "#c342cf", "#05a5b2", "#ed7020", "#4285ed", "#a39616",
  "#dc3479", "#d69c00", "#40a944", "#f58a0b", "#287edb", "#9253dc", "#00ac88", "#db45b3",
  "#e8a317", "#008fbf", "#775be8", "#13a65e", "#f2bd00", "#d66b29", "#8fb91c", "#eb5140",
];

export interface SubagentAvatar {
  shape: HalftoneShape;
  index: number;
  color: string;
  /// 0–1, offsets the working cycle so siblings never morph in unison.
  phase: number;
}

/// MurmurHash3's finalizer. FNV-1a alone barely moves its high bits when only
/// the last character changes, so sequential ids reached 10 of 12 shapes.
function mix(h: number) {
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/// The spawning call id survives streaming, retitles and reloads, so it fixes the face.
export function subagentAvatar(seed: string): SubagentAvatar {
  const pick = (text: string, n: number) => Math.floor((mix(avatarSeed(text)) / 2 ** 32) * n);
  const index = pick(seed, HALFTONE_SHAPES.length);
  return {
    shape: HALFTONE_SHAPES[index],
    index,
    color: SUBAGENT_COLORS[pick(`${seed}:color`, SUBAGENT_COLORS.length)],
    phase: mix(avatarSeed(`${seed}:phase`)) / 2 ** 32,
  };
}

/// A run's state as the avatar draws it. `live` says whether the run can still be working.
export function runAvatarState(run: Pick<SubagentRun, "done" | "outcome">, live = true): SubagentAvatarState {
  if (!run.done) return live ? "working" : "stopped";
  if (run.outcome === "failed") return "failed";
  if (run.outcome === "stopped") return "stopped";
  return "done";
}

/// Streaming has a tool name before the normalized tool type has arrived.
export function streamsSubagent(name: string) {
  return /^(?:Task|Agent|spawn_agent|spawn_subagent|subagent)$/.test(name);
}

const HOLD = 0.75;
const MORPH = 0.65;
const STEP = HOLD + MORPH;
/// Shapes a working agent passes through before coming back to its own.
const CYCLE = 4;
const SETTLE = 0.5;
const SHAKE = 0.45;

/// The field a state draws at time `t`, in seconds.
function stateField(avatar: SubagentAvatar, state: SubagentAvatarState, t: number): Sdf {
  switch (state) {
    case "done":
      return avatar.shape.sdf;
    case "failed":
      return CROSS;
    case "stopped":
      return DASH;
    case "starting": {
      // A seed breathing before the run registers.
      const r = 0.2 + 0.1 * (0.5 - 0.5 * Math.cos((t / 1.1) * TAU));
      return circle(r);
    }
    case "working": {
      const local = t + avatar.phase * STEP * CYCLE;
      const step = Math.floor(local / STEP);
      const k = ease(clamp((local - step * STEP - HOLD) / MORPH, 0, 1));
      // Strides coprime with 12 so each agent's tour visits different shapes.
      const stride = [1, 5, 7, 11][Math.floor(avatar.phase * 4)];
      const at = (s: number) => {
        const n = ((s % CYCLE) + CYCLE) % CYCLE;
        return HALFTONE_SHAPES[(avatar.index + n * stride) % HALFTONE_SHAPES.length].sdf;
      };
      const a = at(step), b = at(step + 1);
      // A quarter turn per morph, accumulated so it never jumps between steps.
      const angle = (step + k) * (Math.PI / 4);
      return (x, y) => {
        const [rx, ry] = rotate(x, y, -angle);
        return a(rx, ry) * (1 - k) + b(rx, ry) * k;
      };
    }
  }
}

/// Where a state change morphs from: the field as it stood when the state changed.
export interface Transition { from: SubagentAvatarState; at: number }

/// Writes each dot's radius (in box units, row by row) into `out` and answers
/// whether the next frame would differ, so a settled avatar leaves the frame loop.
export function paintDots(
  avatar: SubagentAvatar,
  state: SubagentAvatarState,
  t: number,
  transition: Transition | null,
  out: Float32Array,
  reducedMotion = false,
): boolean {
  if (reducedMotion) {
    // No motion at all: the face the state ends on, starting and working included.
    const still = state === "failed" ? CROSS : state === "stopped" ? DASH : avatar.shape.sdf;
    fill(still, out, 0);
    return false;
  }
  let field = stateField(avatar, state, t);
  let moving = state === "starting" || state === "working";
  if (transition) {
    const k = (t - transition.at) / SETTLE;
    if (k < 1) {
      const from = stateField(avatar, transition.from, transition.at);
      const to = field, e = ease(clamp(k, 0, 1));
      field = (x, y) => from(x, y) * (1 - e) + to(x, y) * e;
      moving = true;
    }
  }
  // A failure lands with a shake, as a refused password field does.
  let dx = 0;
  if (state === "failed" && transition) {
    const since = t - transition.at - SETTLE;
    if (since < SHAKE) {
      if (since > 0) dx = 0.16 * Math.sin(since * 42) * (1 - since / SHAKE);
      moving = true;
    }
  }
  fill(field, out, dx);
  return moving;
}

function fill(field: Sdf, out: Float32Array, dx: number) {
  for (let r = 0; r < GRID; r++)
    for (let c = 0; c < GRID; c++) {
      const x = (c + 0.5) * CELL - 1, y = (r + 0.5) * CELL - 1;
      const v = clamp(0.5 - field(x - dx, y) / (2 * FALLOFF), 0, 1);
      // Area tracks coverage, as ink does, so the radius is its square root.
      out[r * GRID + c] = MAX_RADIUS * Math.sqrt(v);
    }
}
