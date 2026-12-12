"use client";

import { useEffect, useRef, type ReactNode } from "react";

import { DOTTED_GUIDE } from "./dottedGuide";
import s from "./page.module.css";

const LOOP = 8000;
const FRAME = 1000 / 30;
/// The CSS fallback holds the lens mid-drift, outline showing and sweep drawn,
/// which is this point in the loop, so the canvas takes over without a jump.
const HELD = 0.25 * LOOP;
const TILT = Math.tan((6 * Math.PI) / 180);
// The page's ink and paper tokens are plain black and white.
const INK = "#000";
const PAPER = "#fff";

type Plate = {
  x: number;
  y: number;
  w: number;
  solid: HTMLCanvasElement;
  outline: HTMLCanvasElement;
  xh: number;
  base: number;
};

const clamp = (n: number) => Math.min(1, Math.max(0, n));
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/// One plate's "a", filled or outlined, drawn once at the canvas's scale.
function raster(w: number, h: number, scale: number, font: string, outline: boolean) {
  const c = document.createElement("canvas");
  c.width = Math.ceil(w * scale);
  c.height = Math.ceil(h * scale);
  const g = c.getContext("2d");
  if (!g) throw new Error("no 2d context");
  g.scale(scale, scale);
  g.font = font;
  g.textAlign = "center";
  // The DOM glyph is centred on the plate and nudged 12 units left, at .9 of
  // the plate's width with its baseline at .64.
  if (outline) {
    g.strokeStyle = PAPER;
    g.lineWidth = 1;
    g.strokeText("a", 0.4892 * w, 0.64 * w);
  } else {
    g.fillStyle = PAPER;
    g.fillText("a", 0.4892 * w, 0.64 * w);
  }
  return c;
}

/// The specimen grid, plus a canvas that animates every lens and sweep on one
/// clock. The DOM underneath keeps a still frame of the same scene, which is
/// what shows without JS, with reduced motion, or if the canvas fails.
export function SpecimenMotion({ className, children }: { className: string; children: ReactNode }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!host || !canvas || !ctx) return;

    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let plates: Plate[] = [];
    let rail: HTMLCanvasElement | null = null;
    let scale = 1;
    let ready = false;
    let visible = false;
    let disposed = false;
    let raf = 0;
    let last = -Infinity;
    let prev = 0;
    let elapsed = HELD;
    let resolution: MediaQueryList | null = null;
    let live = false;

    // Hoisted so build can re-arm its density watch with it.
    function rebuild() {
      if (!ready || disposed) return;
      try {
        build();
        if (live) draw(elapsed);
      } catch {
        fail();
      }
    }

    const build = () => {
      const box = host.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      scale = Math.min(dpr, 2);
      // Moving to a screen of another density changes no CSS size, so the
      // resize observer never hears of it.
      resolution?.removeEventListener("change", rebuild);
      resolution = matchMedia(`(resolution: ${dpr}dppx)`);
      resolution.addEventListener("change", rebuild);
      canvas.width = Math.round(box.width * scale);
      canvas.height = Math.round(box.height * scale);

      // One dotted strip the host's width, drawn once: its gradient spans
      // the viewport-wide rule and its dots count from the rule's start, so
      // both stay in phase with the DOM rules.
      const rule = host.querySelector<HTMLElement>("[data-rules]")?.getBoundingClientRect();
      const x0 = (rule?.left ?? 0) - box.left;
      const x1 = x0 + (rule?.width ?? window.innerWidth);
      rail = document.createElement("canvas");
      rail.width = canvas.width;
      rail.height = Math.max(1, Math.round(scale));
      const r = rail.getContext("2d");
      if (!r) throw new Error("no 2d context");
      r.scale(scale, scale);
      const fill = r.createLinearGradient(x0, 0, x1, 0);
      const { opacity, fadeStart, fadeEnd, dash, gap } = DOTTED_GUIDE;
      const guideColor = `rgb(255 255 255 / ${opacity})`;
      fill.addColorStop(0, "rgb(255 255 255 / 0)");
      fill.addColorStop(fadeStart, guideColor);
      fill.addColorStop(fadeEnd, guideColor);
      fill.addColorStop(1, "rgb(255 255 255 / 0)");
      r.fillStyle = fill;
      const period = dash + gap;
      for (let x = x0 + Math.floor(-x0 / period) * period; x < box.width; x += period) {
        r.fillRect(x, 0, dash, 1);
      }

      // A 1px rule lands on whole device pixels, so the lens's copy must too.
      const snap = (y: number) =>
        scale === dpr ? (Math.round((box.top + y) * dpr) - Math.round(box.top * dpr)) / dpr : y;

      plates = [...host.querySelectorAll<HTMLElement>("[data-plate]")].map((el) => {
        const b = el.getBoundingClientRect();
        const x = b.left - box.left;
        const y = b.top - box.top;
        const font = `${el.dataset.weight} ${0.9 * b.width}px ${getComputedStyle(el).fontFamily}`;
        return {
          x,
          y,
          w: b.width,
          solid: raster(b.width, b.height, scale, font, false),
          outline: raster(b.width, b.height, scale, font, true),
          xh: snap(y + 0.163 * b.width),
          base: snap(y + 0.64 * b.width),
        };
      });
    };

    const draw = (t: number) => {
      const p = (t % LOOP) / LOOP;
      const drift = (1 - Math.cos(p * 2 * Math.PI)) / 2;
      const outline = ease(clamp((p - 0.12) / 0.08)) * (1 - ease(clamp((p - 0.58) / 0.08)));
      const on = ease(clamp((p - 0.12) / 0.1));
      const off = ease(clamp((p - 0.56) / 0.1));

      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, canvas.width / scale, canvas.height / scale);
      ctx.lineWidth = 1;

      for (const a of plates) {
        const r = 0.17 * a.w;
        const cx = a.x + a.w * (0.56 + 0.14 * drift);
        const cy = a.y + a.w * (0.46 + 0.06 * drift);

        ctx.save();
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, 2 * Math.PI);
        ctx.clip();
        ctx.fillStyle = INK;
        ctx.fillRect(cx - r, cy - r, 2 * r, 2 * r);
        if (rail) {
          // Only the lens's span, on whole device pixels so nothing resamples.
          const sx = Math.max(0, Math.floor((cx - r) * scale));
          const sw = Math.min(rail.width - sx, Math.ceil(2 * r * scale) + 2);
          for (const y of [a.xh, a.base]) {
            ctx.drawImage(rail, sx, 0, sw, rail.height, sx / scale, y, sw / scale, rail.height / scale);
          }
        }
        ctx.globalAlpha = 1 - outline;
        ctx.drawImage(a.solid, a.x, a.y, a.solid.width / scale, a.solid.height / scale);
        ctx.globalAlpha = outline;
        ctx.drawImage(a.outline, a.x, a.y, a.outline.width / scale, a.outline.height / scale);
        ctx.restore();

        ctx.beginPath();
        ctx.arc(cx, cy, r - 0.5, 0, 2 * Math.PI);
        ctx.strokeStyle = "rgb(255 255 255 / 0.8)";
        ctx.stroke();

        // The sweep: a white line with a dark edge under it, so it reads over
        // ink and paper, centred on the x-band and tilted 6°.
        if (on > off) {
          const from = 0.19 + 0.62 * off;
          const to = 0.19 + 0.62 * on;
          const y = (u: number) => a.y + a.w * (0.4 - (u - 0.5) * TILT);
          for (const [dy, color] of [[1.5, INK], [0.5, PAPER]] as const) {
            ctx.beginPath();
            ctx.moveTo(a.x + from * a.w, y(from) + dy);
            ctx.lineTo(a.x + to * a.w, y(to) + dy);
            ctx.strokeStyle = color;
            ctx.stroke();
          }
        }
      }
    };

    const fail = () => {
      disposed = true;
      cancelAnimationFrame(raf);
      live = false;
      host.removeAttribute("data-live");
    };

    const running = () =>
      ready && visible && !disposed && !reduced.matches && document.visibilityState === "visible";

    const tick = (now: number) => {
      raf = 0;
      if (!running()) return;
      // A long gap (a stalled tab) is not motion the reader missed.
      elapsed += Math.min(now - prev, 100);
      prev = now;
      if (now - last >= FRAME - 1) {
        last = now;
        try {
          draw(elapsed);
        } catch {
          return fail();
        }
        if (!live) {
          live = true;
          host.setAttribute("data-live", "");
        }
      }
      raf = requestAnimationFrame(tick);
    };

    const update = () => {
      if (reduced.matches && live) {
        live = false;
        host.removeAttribute("data-live");
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
      if (running() && !raf) {
        prev = performance.now();
        raf = requestAnimationFrame(tick);
      } else if (!running() && raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };

    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    // Resizing clears the canvas, so a paused one is redrawn at once.
    const ro = new ResizeObserver(rebuild);

    const plates0 = [...host.querySelectorAll<HTMLElement>("[data-plate]")];
    const family = plates0[0] ? getComputedStyle(plates0[0]).fontFamily : "";
    Promise.all(plates0.map((el) => document.fonts.load(`${el.dataset.weight} 16px ${family}`)))
      .then(() => {
        if (disposed) return;
        build();
        ready = true;
        io.observe(host);
        ro.observe(host);
        const rule = host.querySelector("[data-rules]");
        if (rule) ro.observe(rule);
        update();
      })
      .catch(fail);

    document.addEventListener("visibilitychange", update);
    reduced.addEventListener("change", update);
    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      resolution?.removeEventListener("change", rebuild);
      document.removeEventListener("visibilitychange", update);
      reduced.removeEventListener("change", update);
      host.removeAttribute("data-live");
    };
  }, []);

  return (
    <div ref={hostRef} className={className}>
      {children}
      <canvas ref={canvasRef} aria-hidden="true" className={s.motionCanvas} />
    </div>
  );
}
