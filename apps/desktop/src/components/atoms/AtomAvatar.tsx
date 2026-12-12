import { memo, useLayoutEffect, useRef } from "react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { avatarSeed } from "@/lib/avatarSeed";
import { useTheme } from "@/hooks/useTheme";
import { ATOM_COLORS, atomColor, atomLook } from "./looks";
import { molecule } from "./molecule";
import type { AtomPresence } from "./types";
import "./AtomAvatar.css";

export const ATOM_PRESENCE_LABEL = {
  idle: "Idle", thinking: "Thinking", working: "Working", waiting: "Waiting for a task to finish",
  blocked: "Blocked · needs your input", done: "Done",
} satisfies Record<AtomPresence, string>;

/// A saved look uses the same model in the roster and chat header.
export default memo(function AtomAvatar({ look, presence, size, railIcon = false }: {
  look: string; presence: AtomPresence; size: number; railIcon?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const target = useRef(presence);
  const repaint = useRef<() => void>(undefined);
  const model = atomLook(look);
  const tint = atomColor(look);
  const { resolvedMode } = useTheme();
  const seed = look === model || tint ? 0 : avatarSeed(look);

  useLayoutEffect(() => {
    target.current = presence;
    repaint.current?.();
  }, [presence]);

  useLayoutEffect(() => {
    const host = canvas.current;
    const ctx = host?.getContext("2d");
    if (!host || !ctx) return;
    const paint = molecule(model, seed, target.current, size, tint && ATOM_COLORS[tint], railIcon || (!!tint && resolvedMode === "dark"));
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let visible = true;
    let frame = 0;
    let last = 0;

    const draw = (now: number) => {
      frame = 0;
      if (!visible || document.hidden) { last = 0; return; }
      // The first frame is stamped with `performance.now()` and the rest with
      // rAF's frame time, which can be earlier: a negative step ran the
      // thinking lamp's index below zero and the painter threw.
      const dt = last ? Math.max(0, Math.min((now - last) / 1000, 0.05)) : 0;
      last = now;
      const pixels = Math.round(size * devicePixelRatio);
      if (host.width !== pixels || host.height !== pixels) {
        host.width = host.height = pixels;
      }
      ctx.clearRect(0, 0, pixels, pixels);
      const moving = paint(ctx, target.current, dt, motion.matches);
      if (moving) frame = requestAnimationFrame(draw);
      else last = 0;
    };
    function wake() {
      if (!frame) frame = requestAnimationFrame(draw);
    }
    const observer = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; wake(); });
    observer.observe(host);
    motion.addEventListener("change", wake);
    window.addEventListener("resize", wake);
    document.addEventListener("visibilitychange", wake);
    repaint.current = wake;
    draw(performance.now());
    return () => {
      repaint.current = undefined;
      cancelAnimationFrame(frame);
      observer.disconnect();
      motion.removeEventListener("change", wake);
      window.removeEventListener("resize", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [model, seed, size, tint, resolvedMode, railIcon]);

  const icon = (
    <canvas ref={canvas} role={railIcon ? undefined : "img"} aria-hidden={railIcon || undefined}
      aria-label={railIcon ? undefined : ATOM_PRESENCE_LABEL[presence]} data-presence={presence} data-model={model}
      className={tint ? "shrink-0" : "atom-avatar shrink-0"} style={{ width: size, height: size }} />
  );
  if (railIcon) return icon;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{icon}</TooltipTrigger>
      <TooltipContent>{ATOM_PRESENCE_LABEL[presence]}</TooltipContent>
    </Tooltip>
  );
});
