import type { MarkState } from "@/components/Orb";
import { CELL, dots, VIEWBOX } from "./orbDots";

const C = VIEWBOX / 2 / CELL;
const TAU = Math.PI * 2;

type Cell = {
  c: number;
  r: number;
  /// Offset of the cell's centre from the orb's, in cells.
  x: number;
  y: number;
  d: number;
  /// Angle clockwise from twelve o'clock, in [0, 2π).
  a: number;
  n: number;
  m: number;
  /// Lit with all four neighbours lit: inside the logo's solid side.
  solid?: boolean;
};

/// Deterministic noise in [0, 1), so every mount draws the same "random" pattern.
const noise = (a: number, b: number) => {
  const v = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return v - Math.floor(v);
};

const cell = (c: number, r: number): Cell => {
  const x = c + 0.5 - C;
  const y = r + 0.5 - C;
  return { c, r, x, y, d: Math.hypot(x, y), a: (Math.atan2(x, -y) + TAU) % TAU, n: noise(c, r), m: noise(r + 7, c + 3) };
};

const LIT = dots.map(({ c, r }) => cell(c, r));

const litKeys = new Set(LIT.map((k) => k.r * 64 + k.c));
const isLit = (c: number, r: number) => litKeys.has(r * 64 + c);
for (const k of LIT) k.solid = isLit(k.c - 1, k.r) && isLit(k.c + 1, k.r) && isLit(k.c, k.r - 1) && isLit(k.c, k.r + 1);

/// Every cell whose centre falls inside the circle.
const ALL: Cell[] = [];
for (let r = 0; r < VIEWBOX / CELL; r++)
  for (let c = 0; c < VIEWBOX / CELL; c++) {
    const k = cell(c, r);
    if (k.d < C) ALL.push(k);
  }

/// Receives one pixel: grid cell and opacity.
export type Put = (c: number, r: number, alpha: number) => void;

const frac = (v: number) => v - Math.floor(v);
const clamp = (v: number) => Math.min(1, Math.max(0, v));
const easeInOut = (v: number) => (v < 0.5 ? 4 * v * v * v : 1 - (-2 * v + 2) ** 3 / 2);
const easeOut = (v: number) => 1 - (1 - v) ** 3;
const easeOutBack = (v: number) => 1 + 2.2 * (v - 1) ** 3 + 1.2 * (v - 1) ** 2;

/// Whether the logo has a pixel at an offset from the orb's centre.
const sampled = (x: number, y: number) => isLit(Math.floor(x + C), Math.floor(y + C));

/// Places a pixel at an offset from the orb's centre, snapped to the grid.
const at = (put: Put, x: number, y: number, alpha: number) => put(Math.floor(x + C), Math.floor(y + C), alpha);

const PAINT: Record<MarkState, (t: number, put: Put) => void> = {
  idle: (_t, put) => {
    for (const k of LIT) put(k.c, k.r, 1);
  },

  // The orb sheds itself: the lit side holds while pixels on the shaded side
  // peel off down-right, away from the light, fade, and form again at home,
  // each on its own beat so only some are adrift at once.
  working: (t, put) => {
    for (const k of LIT) {
      const f = frac(t / 2.2 + k.n);
      if (k.solid || k.x + k.y < -2 || f > 0.55) {
        put(k.c, k.r, k.solid || k.x + k.y < -2 ? 1 : Math.min(1, (f - 0.55) / 0.15));
        continue;
      }
      const g = f / 0.55;
      const drift = 2.4 * easeOut(g);
      const spread = (k.m - 0.5) * 0.5;
      at(put, k.x + drift * (0.7 + spread), k.y + drift * (0.7 - spread), 1 - g);
    }
  },

  // A ripple leaves the core and swells the dither as it passes, lighting the
  // gaps on its crest, while stray pixels blink like neurons.
  reasoning: (t, put) => {
    const rho = frac(t / 2.2) * (C + 4) - 2;
    for (const k of ALL) {
      const band = clamp(1 - Math.abs(k.d - rho) / 2);
      const s = k.d > 0 ? 1 - (1.6 * band) / Math.max(k.d, 1.6) : 1;
      if (sampled(k.x * s, k.y * s)) put(k.c, k.r, frac(t / 1.9 + k.n) < 0.05 ? 0.2 : 1);
      else if (band > 0.5 && k.d < C - 0.7) put(k.c, k.r, 0.45 * band);
    }
  },

  // A feeler of pixels reaches out from the shaded side and sweeps back and
  // forth across it, the orb feeling around for something.
  searching: (t, put) => {
    const phi = 0.75 * Math.PI + 1.4 * Math.sin((t / 2.4) * TAU);
    for (const k of LIT) {
      const da = Math.abs(((k.a - phi + 3 * Math.PI) % TAU) - Math.PI);
      const reach = 2.8 * clamp(1 - da / 0.45) * clamp((k.d / C - 0.4) / 0.6);
      at(put, k.x + (k.x / k.d) * reach, k.y + (k.y / k.d) * reach, 1);
    }
  },

  // Pixels fall inward, the rim first, pile into a small dense orb, hold, then
  // spring back out past home and settle.
  compacting: (t, put) => {
    const f = frac(t / 2.6);
    const back = easeOutBack(clamp((f - 0.62) / 0.26));
    for (const k of LIT) {
      const lead = (k.d / C) * 0.15;
      const p = easeInOut(clamp((f - 0.05 + lead) / 0.35)) * (1 - back);
      const s = 1 - 0.55 * p;
      at(put, k.x * s, k.y * s, 1);
    }
  },

  // Calm: the orb rests a shade dimmer, and its pixels blink out one at a
  // time, each on its own slow beat.
  background: (t, put) => {
    for (const k of LIT) put(k.c, k.r, frac(t / 4 + k.n) < 0.07 ? 0.1 : 0.8);
  },

  // The orb bursts apart, hangs, and gathers itself back up for another try.
  retrying: (t, put) => {
    const f = frac(t / 2.4);
    const p = easeOut(clamp(f / 0.3)) * (1 - easeInOut(clamp((f - 0.45) / 0.35)));
    for (const k of LIT) {
      const ang = Math.atan2(k.y, k.x) + (k.n - 0.5) * 1.2;
      const amp = (0.6 + 2.8 * k.m) * p;
      at(put, k.x + Math.cos(ang) * amp, k.y + Math.sin(ang) * amp, 1 - 0.4 * p * k.m);
    }
  },

  // A countdown: the orb crumbles, shaded edge first, its pixels falling
  // away one by one until the lit side goes too, then it forms again whole.
  waiting: (t, put) => {
    const P = 3.2;
    const f = frac(t / P);
    const span = 2 * Math.SQRT2 * C;
    for (const k of LIT) {
      if (f > 0.85) {
        put(k.c, k.r, (f - 0.85) / 0.15);
        continue;
      }
      const order = clamp((Math.SQRT2 * C - (k.x + k.y)) / span + (k.n - 0.5) * 0.25);
      const drop = 0.05 + order * 0.7;
      if (f < drop) {
        put(k.c, k.r, 1);
        continue;
      }
      const dt = (f - drop) * P;
      const alpha = 1 - dt / 0.6;
      if (alpha > 0) at(put, k.x + (k.m - 0.5) * dt * 2, k.y + 12 * dt * dt, alpha);
    }
  },
};

/// Paints `state` at `t` seconds. Every motion loops.
export function paint(state: MarkState, t: number, put: Put) {
  PAINT[state](t, put);
}
