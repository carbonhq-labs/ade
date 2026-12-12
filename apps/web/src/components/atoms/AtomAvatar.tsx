"use client";

import { memo, useLayoutEffect, useRef } from "react";

import { ATOM_COLORS, type AtomLook, type AtomPresence } from "./looks";
import { molecule } from "./molecule";

export const ATOM_PRESENCE_LABEL = {
  idle: "Idle", thinking: "Thinking", working: "Working", waiting: "Waiting for a task to finish",
  blocked: "Blocked · needs your input", done: "Done",
} satisfies Record<AtomPresence, string>;

/// The app's Atom avatar: a halftone molecule that moves with the Atom's presence.
/// Drawn for a dark window, the way the app draws it in dark mode.
export const AtomAvatar = memo(function AtomAvatar({ look, tint, presence = "idle", size, className, decorative }: {
  look: AtomLook; tint?: keyof typeof ATOM_COLORS; presence?: AtomPresence; size: number; className?: string;
  decorative?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const target = useRef(presence);
  const repaint = useRef<() => void>(undefined);

  useLayoutEffect(() => {
    target.current = presence;
    repaint.current?.();
  }, [presence]);

  useLayoutEffect(() => {
    const host = canvas.current;
    const ctx = host?.getContext("2d");
    if (!host || !ctx) return;
    const paint = molecule(look, 0, target.current, size, tint && ATOM_COLORS[tint], !!tint);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let visible = true;
    let frame = 0;
    let last = 0;

    const draw = (now: number) => {
      frame = 0;
      if (!visible || document.hidden) { last = 0; return; }
      // rAF's frame time can sit before the first `performance.now()` stamp; a negative step breaks the painter.
      const dt = last ? Math.max(0, Math.min((now - last) / 1000, 0.05)) : 0;
      last = now;
      const pixels = Math.round(size * devicePixelRatio);
      if (host.width !== pixels || host.height !== pixels) host.width = host.height = pixels;
      ctx.clearRect(0, 0, pixels, pixels);
      if (paint(ctx, target.current, dt, motion.matches)) frame = requestAnimationFrame(draw);
      else last = 0;
    };
    function wake() {
      if (!frame) frame = requestAnimationFrame(draw);
    }
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; wake(); });
    observer.observe(host);
    motion.addEventListener("change", wake);
    document.addEventListener("visibilitychange", wake);
    repaint.current = wake;
    draw(performance.now());
    return () => {
      repaint.current = undefined;
      cancelAnimationFrame(frame);
      observer.disconnect();
      motion.removeEventListener("change", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [look, size, tint]);

  // An untinted look is painted for light and inverted for dark, as the app's `.atom-avatar` rule does.
  return (
    <canvas ref={canvas} role={decorative ? undefined : "img"} aria-hidden={decorative || undefined}
      aria-label={decorative ? undefined : ATOM_PRESENCE_LABEL[presence]} data-presence={presence}
      className={className} style={{ width: size, height: size, flexShrink: 0,
        filter: tint ? undefined : "invert(1) hue-rotate(180deg)" }} />
  );
});
