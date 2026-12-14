import { useEffect, useRef } from "react";

const palettes: Record<string, [string, string]> = {
  plus: ["#0e1c31", "#2b517c"],
  pro: ["#0a211b", "#185447"],
  max: ["#211333", "#553382"],
};

export default function PlanArtwork({ plan }: { plan: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [base, ink] = palettes[plan] ?? palettes.plus;
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const pitch = 7;
    const paint = (time: number) => {
      const width = canvas.width / 2;
      const height = canvas.height / 2;
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = ink;
      ctx.beginPath();
      for (let column = 0; column * pitch / 2 <= width + pitch; column++) {
        const x = column * pitch / 2;
        const u = x / width;
        const crest = 0.64 + 0.32 * Math.sin(time / 3400 + u * 3.2) + 0.18 * Math.sin(u * 5 - time / 2100);
        for (let y = (column % 2) * pitch / 2; y <= height; y += pitch) {
          const tone = crest + 0.12 * Math.cos(y / 20 + u * 4) - y / height * 0.66;
          if (tone <= 0) continue;
          const radius = Math.min(1, tone) * pitch / 3;
          ctx.moveTo(x + radius, y);
          ctx.arc(x, y, radius, 0, Math.PI * 2);
        }
      }
      ctx.fill();
    };
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let visible = false;
    let frame = 0;
    let last = 0;
    function tick(time: number) {
      if (time - last >= 1000 / 24) {
        paint(time);
        last = time;
      }
      frame = requestAnimationFrame(tick);
    }
    const update = () => {
      cancelAnimationFrame(frame);
      if (visible && !motion.matches) frame = requestAnimationFrame(tick);
      else paint(0);
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    const resize = new ResizeObserver(([{ contentRect }]) => {
      canvas.width = Math.round(contentRect.width * 2);
      canvas.height = Math.round(contentRect.height * 2);
      ctx.scale(2, 2);
      paint(last);
    });
    resize.observe(canvas);
    observer.observe(canvas);
    motion.addEventListener("change", update);
    return () => {
      observer.disconnect();
      resize.disconnect();
      motion.removeEventListener("change", update);
      cancelAnimationFrame(frame);
    };
  }, [ink]);
  return <canvas ref={ref} aria-hidden className="absolute inset-0 -z-10 size-full"
    style={{ background: base, maskImage: "linear-gradient(black, transparent)" }} />;
}
