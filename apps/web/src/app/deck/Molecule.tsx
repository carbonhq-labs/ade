"use client";

import { useLayoutEffect, useRef } from "react";
import { ATOM_COLORS, type AtomLook, type AtomPresence } from "@/components/atoms/looks";
import { molecule } from "@/components/atoms/molecule";

/// A halftone molecule painted for a light page, the home page's hero mark.
/// Turns slowly while on screen; still under reduced motion and in print.
export function Molecule({ look = "carbon", size, seed = 0, presence = "working" }: {
  look?: AtomLook; size: number; seed?: number; presence?: AtomPresence;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const host = canvas.current;
    const ctx = host?.getContext("2d");
    if (!host || !ctx) return;
    const paint = molecule(look, seed, presence, size, ATOM_COLORS.blue);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let last = 0;
    let visible = true;

    const draw = (now: number) => {
      frame = 0;
      if (!visible || document.hidden) { last = 0; return; }
      const dt = last ? Math.max(0, Math.min((now - last) / 1000, 0.05)) : 0;
      last = now;
      // Twice the CSS size: the deck scales slides up past 1:1 on large screens.
      const pixels = Math.round(size * Math.max(2, devicePixelRatio));
      if (host.width !== pixels) host.width = host.height = pixels;
      ctx.clearRect(0, 0, pixels, pixels);
      // The painter sizes its dots off the canvas's own width.
      if (paint(ctx, presence, dt, motion.matches)) frame = requestAnimationFrame(draw);
    };
    const wake = () => { if (!frame) frame = requestAnimationFrame(draw); };
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; wake(); });
    observer.observe(host);
    document.addEventListener("visibilitychange", wake);
    draw(performance.now());
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", wake);
    };
  }, [look, size, seed, presence]);

  return <canvas ref={canvas} aria-hidden style={{ width: size, height: size, flexShrink: 0 }} />;
}
