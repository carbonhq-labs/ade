import { memo, useEffect, useLayoutEffect, useRef } from "react";

import {
  GRID, paintDots, subagentAvatar,
  type SubagentAvatar as Avatar, type SubagentAvatarState, type Transition,
} from "@/lib/subagentAvatars";
import { cn } from "@/lib/utils";

/// A subagent's halftone face: a grid of dots morphing per state, drawn by
/// [subagentAvatars](../lib/subagentAvatars.ts).
///
/// Every avatar shares one `requestAnimationFrame` loop capped at 30fps, the way
/// [LogoOrb](./LogoOrb.tsx) does, and leaves it once settled: a transcript full
/// of finished agents costs nothing per frame. One off screen is skipped.

type Entry = {
  canvas: HTMLCanvasElement;
  avatar: Avatar;
  state: SubagentAvatarState;
  transition: Transition | null;
  /// CSS pixels, from a ResizeObserver so a frame never reads layout.
  size: number;
  visible: boolean;
  moving: boolean;
};

const FRAME_MS = 1000 / 30;
const entries = new Set<Entry>();
const byCanvas = new WeakMap<Element, Entry>();
const radii = new Float32Array(GRID * GRID);
let raf = 0;
let last = 0;

const reducedMotion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
reducedMotion?.addEventListener("change", () => {
  for (const e of entries) draw(e, performance.now());
  wake();
});

let intersections: IntersectionObserver | null = null;
let resizes: ResizeObserver | null = null;
const observe = (e: Entry) => {
  intersections ??= new IntersectionObserver((records) => {
    for (const record of records) {
      const entry = byCanvas.get(record.target);
      if (!entry) continue;
      entry.visible = record.isIntersecting;
      if (entry.visible) draw(entry, performance.now());
    }
    wake();
  });
  resizes ??= new ResizeObserver((records) => {
    for (const record of records) {
      const entry = byCanvas.get(record.target);
      if (!entry) continue;
      entry.size = record.contentRect.width;
      draw(entry, performance.now());
    }
    wake();
  });
  intersections.observe(e.canvas);
  resizes.observe(e.canvas);
};

function draw(e: Entry, now: number) {
  const { canvas } = e;
  const dpr = window.devicePixelRatio || 1;
  const px = Math.max(1, Math.round(e.size * dpr));
  if (canvas.width !== px) canvas.width = canvas.height = px;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  e.moving = paintDots(e.avatar, e.state, now / 1000, e.transition, radii, !!reducedMotion?.matches);
  ctx.clearRect(0, 0, px, px);
  ctx.fillStyle = e.avatar.color;
  // A stopped agent is still its colour, only quieter.
  ctx.globalAlpha = e.state === "stopped" ? 0.5 : 1;
  const half = px / 2, cell = px / GRID;
  // Dots under a device pixel shimmer as they antialias in and out, so they drop.
  const floor = 0.35 / half;
  ctx.beginPath();
  for (let i = 0; i < radii.length; i++) {
    const r = radii[i];
    if (r < floor) continue;
    const x = ((i % GRID) + 0.5) * cell, y = (Math.floor(i / GRID) + 0.5) * cell;
    ctx.moveTo(x + r * half, y);
    ctx.arc(x, y, r * half, 0, Math.PI * 2);
  }
  ctx.fill();
}

function tick(now: number) {
  raf = 0;
  if (now - last >= FRAME_MS) {
    last = now;
    for (const e of entries) if (e.moving && e.visible) draw(e, now);
  }
  wake();
}

function wake() {
  if (raf) return;
  for (const e of entries) {
    if (e.moving && e.visible) {
      raf = requestAnimationFrame(tick);
      return;
    }
  }
}

/// One face per subagent, keyed on the spawning call id so streaming, retitles
/// and reloads keep it. Animation is owned by the shared loop, never React.
export default memo(function SubagentAvatar({ seed, state, className }: {
  seed: string;
  state: SubagentAvatarState;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const entry = useRef<Entry | null>(null);
  const avatar = subagentAvatar(seed);

  useLayoutEffect(() => {
    const canvas = ref.current!;
    const e: Entry = { canvas, avatar, state, transition: null, size: canvas.clientWidth, visible: true, moving: false };
    entry.current = e;
    entries.add(e);
    byCanvas.set(canvas, e);
    observe(e);
    // Drawn before paint, so a mount never shows an empty frame.
    draw(e, performance.now());
    wake();
    return () => {
      entries.delete(e);
      intersections?.unobserve(canvas);
      resizes?.unobserve(canvas);
      entry.current = null;
    };
    // The state is taken over by the effect below; a new seed is a new face.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  useEffect(() => {
    const e = entry.current;
    if (!e || e.state === state) return;
    e.transition = { from: e.state, at: performance.now() / 1000 };
    e.state = state;
    draw(e, performance.now());
    wake();
  }, [state]);

  return <canvas ref={ref} aria-hidden data-subagent-avatar={avatar.shape.id} data-state={state}
    className={cn("inline-block size-6 shrink-0 align-middle", className)} />;
});
