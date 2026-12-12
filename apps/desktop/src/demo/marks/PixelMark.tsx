import type { CSSProperties } from "react";

import type { MarkState } from "@/components/Orb";

/// Explorations D and E for CBN-173, after loaders.wtf: a 3×3 matrix of rounded
/// pixels stepping frame by frame. Each pattern is a function of frame and cell,
/// compiled once into one CSS keyframes per cell with `step-end` timing, so the
/// page runs no script per frame and reduced motion stops it in CSS.

type Pattern = { frames: number; fps: number; at: (f: number, r: number, c: number) => number };
export type PixelFamily = "pixel" | "bars";

const N = 3;
const DIM = 0.15;

/// Outer 8 cells clockwise from the top-left.
const RING: [number, number][] = [
  [0, 0], [0, 1], [0, 2], [1, 2], [2, 2], [2, 1], [2, 0], [1, 0],
];
const ringIndex = (r: number, c: number) => RING.findIndex(([y, x]) => y === r && x === c);

/// Brightness of a trail cell `age` frames behind the head.
const tail = (age: number, steps = [1, 0.5, 0.2]) => steps[age] ?? 0;

/// Deterministic noise in [0, 1), so every mount draws the same "random" pattern.
const noise = (a: number, b: number) => {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

const PING = [0, 1, 2, 2, 1, 0];

const PIXEL: Record<MarkState, Pattern> = {
  // A lit cell with a fading tail runs the rim.
  working: {
    frames: 8,
    fps: 10,
    at: (f, r, c) => {
      const p = ringIndex(r, c);
      return p < 0 ? 0 : tail((f - p + 8) % 8);
    },
  },
  // Cells fire and fade out of step, like neurons.
  reasoning: {
    frames: 18,
    fps: 10,
    at: (f, r, c) => {
      const i = r * N + c;
      if (noise(i, 1) < 0.2) return 0;
      const start = Math.floor(noise(i, 2) * 18);
      return tail((f - start + 18) % 18, [1, 0.55, 0.22]);
    },
  },
  // The rim lights, then the centre alone, then the rim again.
  compacting: {
    frames: 6,
    fps: 6,
    at: (f, r, c) => {
      const level = Math.max(Math.abs(r - 1), Math.abs(c - 1));
      const seq = [1, 1, 0, 0, 0, 1];
      return level === seq[f] ? 1 : level < seq[f] ? 0.25 : 0;
    },
  },
  // A column sweeps across and back.
  searching: {
    frames: 6,
    fps: 8,
    at: (f, _r, c) => (c === PING[f] ? 1 : 0),
  },
  // One dim pixel snakes through every cell, row by row.
  background: {
    frames: 9,
    fps: 4,
    at: (f, r, c) => {
      const s = r * N + (r % 2 ? N - 1 - c : c);
      return 0.85 * tail((f - s + 9) % 9, [1, 0.4]);
    },
  },
  // A ripple breathes out from the centre.
  waiting: {
    frames: 16,
    fps: 10,
    at: (f, r, c) => {
      const d = Math.hypot(r - 1, c - 1);
      return 0.8 * (0.5 + 0.5 * Math.cos((2 * Math.PI * f) / 16 - d * 1.4));
    },
  },
  // The whole matrix blinks twice, then rests on its centre.
  retrying: {
    frames: 10,
    fps: 10,
    at: (f, r, c) => {
      if (f === 0 || f === 2) return 1;
      if (f === 1 || f === 3) return 0.2;
      return r === 1 && c === 1 ? 0.9 : 0;
    },
  },
  idle: { frames: 1, fps: 1, at: (_f, r, c) => (r === 1 || c === 1 ? 0.7 : 0) },
};

/// Bars: each column is a level meter, lit from the bottom row up to `h`.
const bars = (frames: number, fps: number, height: (f: number, c: number) => number): Pattern => ({
  frames,
  fps,
  at: (f, r, c) => (N - 1 - r < height(f, c) ? 1 : 0),
});

const tri = (f: number, n: number) => 1 - Math.abs(((2 * f) / n) % 2 - 1);

const BARS: Record<MarkState, Pattern> = {
  working: bars(12, 12, (f, c) => 1 + Math.round(1 + Math.sin((2 * Math.PI * f) / 12 + c * 1.2))),
  reasoning: bars(10, 8, (f, c) => 1 + Math.floor(noise(f, c + 9) * 3)),
  compacting: bars(6, 8, (f, c) => [3, 3, 2, 1, 1, 2][(f + Math.abs(c - 1)) % 6]),
  searching: bars(6, 8, (f, c) => (c === PING[f] ? 3 : 1)),
  background: bars(16, 5, (f, c) => 1 + Math.round(0.5 + 0.5 * Math.sin((2 * Math.PI * f) / 16 + c * 1.5))),
  waiting: bars(12, 8, (f) => 1 + Math.round(2 * tri(f, 12))),
  retrying: bars(10, 10, (f) => (f === 0 || f === 2 ? 3 : 1)),
  idle: bars(1, 1, (_f, c) => [2, 3, 2][c]),
};

const FAMILIES: Record<PixelFamily, Record<MarkState, Pattern>> = { pixel: PIXEL, bars: BARS };

const opacity = (v: number) => +(DIM + (1 - DIM) * Math.min(1, Math.max(0, v))).toFixed(3);

/// One `@keyframes` per family, state and cell, built from the patterns above.
function compile() {
  const out: string[] = [];
  for (const [family, states] of Object.entries(FAMILIES)) {
    for (const [state, p] of Object.entries(states)) {
      if (p.frames < 2) continue;
      for (let i = 0; i < N * N; i++) {
        const r = Math.floor(i / N);
        const c = i % N;
        const stops = Array.from({ length: p.frames }, (_, f) => {
          const pct = +((f / p.frames) * 100).toFixed(3);
          return `${pct}%{opacity:${opacity(p.at(f, r, c))}}`;
        });
        stops.push(`100%{opacity:${opacity(p.at(0, r, c))}}`);
        out.push(`@keyframes pm-${family}-${state}-${i}{${stops.join("")}}`);
      }
    }
  }
  out.push(
    ".pm{display:inline-block;flex-shrink:0;overflow:visible}",
    ".pm rect{fill:currentColor}",
    ".pm-glow{filter:drop-shadow(0 0 1.2px currentColor)}",
    ".pm-paused rect{animation-play-state:paused!important}",
    "@media (prefers-reduced-motion: reduce){.pm rect{animation:none!important}}",
  );
  return out.join("\n");
}

// Rewritten rather than skipped when present, so a hot reload picks up edited patterns.
if (typeof document !== "undefined") {
  let style = document.getElementById("pixel-mark-styles");
  if (!style) {
    style = document.createElement("style");
    style.id = "pixel-mark-styles";
    document.head.appendChild(style);
  }
  style.textContent = compile();
}

const PITCH = 8;
const CELL = 6.4;
const OFFSET = (24 - (PITCH * (N - 1) + CELL)) / 2;

export default function PixelMark({
  family = "pixel",
  state = "idle",
  size = 20,
  speed = 1,
  paused = false,
  label,
}: {
  family?: PixelFamily;
  state?: MarkState;
  size?: number;
  speed?: number;
  paused?: boolean;
  label?: string;
}) {
  const p = FAMILIES[family][state];
  const duration = p.frames / p.fps / speed;
  // Glow reads as blur at row sizes, where it only softens the pixel edges.
  const glow = size >= 28;

  return (
    <svg
      viewBox="0 0 24 24"
      className={["pm", glow && "pm-glow", paused && "pm-paused"].filter(Boolean).join(" ")}
      style={{ width: size, height: size }}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {Array.from({ length: N * N }, (_, i) => {
        const r = Math.floor(i / N);
        const c = i % N;
        const style: CSSProperties = { opacity: opacity(p.at(0, r, c)) };
        if (p.frames > 1) style.animation = `pm-${family}-${state}-${i} ${duration}s step-end infinite`;
        return (
          <rect
            key={i}
            x={OFFSET + c * PITCH}
            y={OFFSET + r * PITCH}
            width={CELL}
            height={CELL}
            rx={1.6}
            style={style}
          />
        );
      })}
    </svg>
  );
}
