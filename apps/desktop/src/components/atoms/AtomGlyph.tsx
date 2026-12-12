import { useLayoutEffect, useRef } from "react";
import { useTheme } from "@/hooks/useTheme";
import type { AtomLook } from "./looks";
import { molecule } from "./molecule";

export default function AtomGlyph({ model, color, size }: {
  model: AtomLook; color?: string; size: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { resolvedMode } = useTheme();
  useLayoutEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    canvas.width = canvas.height = Math.round(size * devicePixelRatio);
    const paint = molecule(model, 0, "idle", size, color, !!color && resolvedMode === "dark");
    paint(ctx, "idle", 0, true);
  }, [model, color, size, resolvedMode]);

  return <canvas aria-hidden ref={ref} className={!color ? "atom-avatar" : undefined} style={{ width: size, height: size }} />;
}
