import { useEffect, useRef } from "react";

import type { MarkState } from "@/components/Orb";
import { orbDot, VIEWBOX } from "@/lib/orbDots";
import { paint } from "@/lib/orbPixels";

// A shared clock keeps visible marks in sync and caps the whole sidebar at 30 fps.
type Entry = {
  canvas: HTMLCanvasElement;
  state: MarkState;
  size: number;
  speed: number;
  paused: boolean;
  /// The time a paused mark froze at, in seconds.
  frozen: number;
  visible: boolean;
  color: string;
  colorEpoch: number;
  colorRead: number;
};

const FRAME_MS = 1000 / 30;
const COLOR_TTL_MS = 2000;

const entries = new Set<Entry>();
const byCanvas = new WeakMap<Element, Entry>();
let raf = 0;
let last = 0;
let colorEpoch = 0;

const reducedMotion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;

const animates = (e: Entry) => e.state !== "idle" && !e.paused && !reducedMotion?.matches;
const timeOf = (e: Entry, now: number) => (e.paused ? e.frozen : (now / 1000) * e.speed);

let observer: IntersectionObserver | null = null;
const intersection = () =>
  (observer ??= new IntersectionObserver((records) => {
    for (const record of records) {
      const e = byCanvas.get(record.target);
      if (!e) continue;
      e.visible = record.isIntersecting;
      if (e.visible) draw(e, performance.now());
    }
    wake();
  }));

// A theme switch changes the ink on <html> without touching any mark.
if (typeof MutationObserver === "function" && typeof document !== "undefined") {
  new MutationObserver(() => {
    colorEpoch++;
    for (const e of entries) if (!animates(e)) draw(e, performance.now());
  }).observe(document.documentElement, { attributes: true });
}
reducedMotion?.addEventListener("change", () => {
  for (const e of entries) draw(e, performance.now());
  wake();
});

function draw(e: Entry, now: number) {
  const { canvas } = e;
  const px = Math.max(1, Math.round(e.size * (window.devicePixelRatio || 1)));
  if (canvas.width !== px) canvas.width = canvas.height = px;
  if (e.colorEpoch !== colorEpoch || now - e.colorRead > COLOR_TTL_MS) {
    e.color = getComputedStyle(canvas).color;
    e.colorEpoch = colorEpoch;
    e.colorRead = now;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const paths = new Map<number, Path2D>();
  const t = reducedMotion?.matches ? 0 : timeOf(e, now);
  paint(reducedMotion?.matches ? "idle" : e.state, t, (c, r, alpha) => {
    const key = Math.round(alpha * 20);
    if (key <= 0) return;
    let path = paths.get(key);
    if (!path) paths.set(key, (path = new Path2D()));
    const { x, y, radius } = orbDot(c, r);
    path.moveTo(x + radius, y);
    path.arc(x, y, radius, 0, Math.PI * 2);
  });

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, px, px);
  ctx.setTransform(px / VIEWBOX, 0, 0, px / VIEWBOX, 0, 0);
  ctx.save();
  ctx.beginPath();
  ctx.arc(VIEWBOX / 2, VIEWBOX / 2, VIEWBOX / 2, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = e.color;
  for (const [key, path] of paths) {
    ctx.globalAlpha = key / 20;
    ctx.fill(path);
  }
  ctx.restore();
}

function loop(now: number) {
  raf = 0;
  if (now - last >= FRAME_MS) {
    last = now;
    for (const e of entries) if (e.visible && animates(e)) draw(e, now);
  }
  wake();
}

function wake() {
  if (raf) return;
  for (const e of entries)
    if (e.visible && animates(e)) {
      raf = requestAnimationFrame(loop);
      return;
    }
}

/// The logo orb, animated for `state`. Colour is `currentColor`; `speed` scales
/// time and `paused` freezes the current frame. Reduced motion draws the logo still.
export default function LogoOrb({
  state,
  size,
  speed = 1,
  paused = false,
  label,
}: {
  state: MarkState;
  size: number;
  speed?: number;
  paused?: boolean;
  label?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const entry = useRef<Entry | null>(null);

  useEffect(() => {
    const canvas = ref.current!;
    const e: Entry = {
      canvas,
      state,
      size,
      speed,
      paused,
      frozen: 0,
      visible: false,
      color: "",
      colorEpoch: -1,
      colorRead: 0,
    };
    entry.current = e;
    entries.add(e);
    byCanvas.set(canvas, e);
    intersection().observe(canvas);
    return () => {
      intersection().unobserve(canvas);
      entries.delete(e);
      entry.current = null;
    };
    // Props reach a live entry through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const e = entry.current;
    if (!e) return;
    const now = performance.now();
    if (paused && !e.paused) e.frozen = timeOf(e, now);
    Object.assign(e, { state, size, speed, paused });
    draw(e, now);
    wake();
  }, [state, size, speed, paused]);

  return (
    <canvas
      ref={ref}
      role={label ? "img" : undefined}
      aria-label={label}
      className="block"
      style={{ width: size, height: size }}
    />
  );
}
