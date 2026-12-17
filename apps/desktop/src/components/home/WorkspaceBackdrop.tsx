import { useEffect, useRef } from "react";
import { useWorkspacePreview } from "@/components/WorkspacePreview";
import { useTheme } from "@/hooks/useTheme";

export default function WorkspaceBackdrop() {
  const preview = useWorkspacePreview();
  const { theme, resolvedMode } = useTheme();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const node = canvas.current;
    const context = node?.getContext("2d");
    if (!node || !context) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let visible = false;
    let width = 0;
    let height = 0;
    let timer: number | undefined;

    const paint = () => {
      window.clearTimeout(timer);
      if (!width || !height) return;
      const t = motion.matches ? 0 : performance.now() / 1000;
      context.clearRect(0, 0, width, height);
      context.beginPath();
      for (let y = 3, row = 0; y < height; y += 6, row++) {
        const v = y / height;
        const fade = (1 - v) ** 1.35;
        const phase = 3 * v + t * 0.53 + Math.sin(5 * v - t * 0.27);
        for (let x = row % 2 ? 6 : 0; x < width; x += 12) {
          const u = x / width;
          const wave = Math.sin(9 * u + phase)
            + 0.6 * Math.cos(14 * u - 4 * v - t * 0.38);
          const radius = fade * (1.55 + 0.87 * wave);
          if (radius < 0.22) continue;
          context.moveTo(x + radius, y);
          context.arc(x, y, radius, 0, Math.PI * 2);
        }
      }
      context.fill();
      if (visible && !document.hidden && !motion.matches) timer = window.setTimeout(paint, 50);
    };

    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      paint();
    });
    const size = new ResizeObserver(([entry]) => {
      ({ width, height } = entry.contentRect);
      const scale = Math.min(window.devicePixelRatio, 2);
      node.width = Math.round(width * scale);
      node.height = Math.round(height * scale);
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.fillStyle = getComputedStyle(node).color;
      paint();
    });
    intersection.observe(node);
    size.observe(node);
    motion.addEventListener("change", paint);
    document.addEventListener("visibilitychange", paint);
    return () => {
      window.clearTimeout(timer);
      intersection.disconnect();
      size.disconnect();
      motion.removeEventListener("change", paint);
      document.removeEventListener("visibilitychange", paint);
    };
  }, [theme, resolvedMode]);

  return <canvas ref={canvas} aria-hidden
    className="pointer-events-none absolute inset-x-0 top-0 -z-10 w-full text-foreground opacity-[0.15]"
    style={{ height: preview ? "58.8%" : "42%" }} />;
}
