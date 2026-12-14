import { useLayoutEffect, useRef } from "react";
import render from "html2canvas-pro";
import { ease, mix } from "@/components/onboarding/intro";

type Dot = { x: number; y: number; radius: number };

/// Keep text and icons from the laid-out screen, tracing large surfaces only at their edges.
async function sample(element: HTMLElement, width: number, height: number, signal: AbortSignal) {
  const box = element.getBoundingClientRect();
  const mask = await render(element, {
    x: -box.left, y: -box.top, width, height, scale: 1, signal, logging: false, backgroundColor: null,
    ignoreElements: node => node.tagName === "IFRAME",
    onclone(doc, root) {
      root.style.opacity = "1";
      const style = doc.createElement("style");
      style.textContent = `
        *, *::before, *::after {
          background: transparent !important; color: white !important; border-color: transparent !important;
          box-shadow: none !important; text-shadow: none !important; animation: none !important;
        }
        input, form[aria-label=Server] button:not(.absolute), .composer-card { border-color: white !important; }
      `;
      doc.head.append(style);
    },
  });
  const ctx = mask.getContext("2d")!;
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 1.4;
  for (const node of element.querySelectorAll(".content-backdrop, aside, [role=tab], nav [aria-current=page]")) {
    const { x, y, width: w, height: h } = node.getBoundingClientRect();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 8);
    ctx.stroke();
  }
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const points: Dot[] = [];
  for (let y = 0; y < height - 2; y += 3) {
    for (let x = 0; x < width - 2; x += 3) {
      let ink = 0;
      for (let j = y; j < y + 3; j++) {
        const a = 4 * (j * width + x) + 3;
        ink += pixels[a] + pixels[a + 4] + pixels[a + 8];
      }
      if (ink > 140) points.push({ x: x + 1, y: y + 1, radius: Math.min(1.32, .38 + ink / 1700) });
    }
  }
  return points;
}

function animate(canvas: HTMLCanvasElement, from: Dot[], to: Dot[], width: number, height: number) {
  const ctx = canvas.getContext("2d")!;
  const ratio = Math.min(2, devicePixelRatio);
  canvas.width = width * ratio;
  canvas.height = height * ratio;
  ctx.scale(ratio, ratio);
  ctx.fillStyle = getComputedStyle(canvas).color;
  const count = Math.max(from.length, to.length);
  const reach = Math.min(width, height, 880);
  const dots = Array.from({ length: count }, (_, i) => {
    const a = from[Math.floor(i * from.length / count)];
    const b = to[Math.floor(i * to.length / count)];
    const u = i / count;
    const lane = i % 9;
    const depth = (i * 43 % 101) / 100;
    const phase = lane * Math.PI * 2 / 9 + 1.6 * Math.sin(u * 6);
    return {
      a, b, phase, depth, u,
      lag: 155 + u * 185 + depth * 52,
      spread: reach * (.19 + depth * .035),
    };
  });

  return (ms: number) => {
    ctx.clearRect(0, 0, width, height);
    ctx.beginPath();
    for (const { a, b, phase, depth, lag, spread, u } of dots) {
      const t = (ms - lag) / 1080;
      const release = ease(t / .48);
      const settle = ease((t - .52) / .48);
      const lift = release - settle;
      const angle = phase + 5.2 * t;
      const x = mix(mix(a.x, width * (.16 + .68 * u), release), b.x, settle) + lift * spread * .5 * Math.cos(angle);
      const y = mix(mix(a.y, height * .5, release), b.y, settle) + lift * spread * Math.sin(angle);
      const radius = mix(a.radius, b.radius, ease(t)) + lift * (.35 * Math.cos(angle) + depth * .4);
      ctx.moveTo(x + radius, y);
      ctx.arc(x, y, radius, 0, 2 * Math.PI);
    }
    ctx.fill();
  };
}

export default function LandingMorph({ done }: { done: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const host = canvas.parentElement!;
    const source = host.querySelector<HTMLElement>("form[aria-label=Server]")!;
    const target = host.querySelector<HTMLElement>(".task-landing")!;
    const { clientWidth: width, clientHeight: height } = canvas;
    const controller = new AbortController();
    const { signal } = controller;
    let frame = 0;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const skip = () => { if (!signal.aborted) done(); };
    motion.addEventListener("change", skip, { signal });
    window.addEventListener("resize", skip, { signal });
    const timeout = window.setTimeout(skip, 4000);

    async function start() {
      const [from, to] = await Promise.all([sample(source, width, height, signal), sample(target, width, height, signal)]);
      if (signal.aborted || !from.length || !to.length) return skip();
      const draw = animate(canvas, from, to, width, height);
      const started = performance.now();
      function tick(now: number) {
        const ms = now - started;
        const enter = ease(ms / 210);
        const reveal = ease((ms - 1480) / 380);
        source.style.opacity = String(1 - enter);
        canvas.style.opacity = String(enter * (1 - reveal));
        target.style.opacity = String(reveal);
        draw(ms);
        if (reveal === 1) done();
        else frame = requestAnimationFrame(tick);
      }
      frame = requestAnimationFrame(tick);
    }

    frame = requestAnimationFrame(() => { start().catch(skip); });
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
      cancelAnimationFrame(frame);
      source.style.removeProperty("opacity");
      target.style.removeProperty("opacity");
    };
  }, [done]);

  return <canvas ref={ref} aria-hidden className="pointer-events-none fixed inset-0 z-40 size-full" />;
}
