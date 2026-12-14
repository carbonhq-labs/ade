import { useLayoutEffect, useRef } from "react";
import { ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { paintIntro } from "./intro";
import "./welcome.css";

const wordmark = new Image();
wordmark.src = "/assets/carbon-logo.svg";

export default function Welcome({ intro, settle, start }: { intro: boolean; settle: () => void; start: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!intro) return;
    const surface = canvas.current!;
    const heading = title.current!;
    const copy = controls.current!;
    let frame = 0;
    let disposed = false;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const skip = () => settle();
    motion.addEventListener("change", skip);
    let draw: ReturnType<typeof paintIntro> | undefined;
    const resize = new ResizeObserver(() => {
      if (draw && surface.clientWidth && heading.clientWidth) draw = paintIntro(surface, wordmark, heading);
    });
    resize.observe(surface);
    const animations: Animation[] = [];
    Promise.all([wordmark.decode(), document.fonts?.load('500 56px "Carbon Sans Variable"')]).then(() => {
      if (disposed) return;
      draw = paintIntro(surface, wordmark, heading);
      const fade = heading.animate([{ opacity: 0 }, { opacity: 1 }], { delay: 3050, duration: 490, fill: "both" });
      const reveal = copy.animate([{ opacity: 0, transform: "translateY(12px)" }, { opacity: 1, transform: "none" }],
        { delay: 3320, duration: 520, fill: "both", easing: "ease-out" });
      animations.push(fade, reveal);
      const paint = () => {
        const time = Number(reveal.currentTime);
        draw?.(time);
        if (time < 3540) frame = requestAnimationFrame(paint);
      };
      paint();
      reveal.onfinish = settle;
    }).catch(() => { if (!disposed) settle(); });
    return () => {
      disposed = true;
      resize.disconnect();
      motion.removeEventListener("change", skip);
      cancelAnimationFrame(frame);
      animations.forEach(animation => animation.cancel());
    };
  }, [intro, settle]);

  return (
    <section className="welcome flex flex-col items-center text-center" data-intro={intro}>
      {intro && <canvas ref={canvas} className="pointer-events-none fixed inset-0 size-full" aria-hidden />}
      <h1 ref={title} className="relative text-[clamp(28px,8.2vw,64px)] leading-[1.14] font-medium tracking-[-.055em] whitespace-nowrap">Welcome to Carbon</h1>
      <div ref={controls} className="relative">
        <p className="mt-4 text-[clamp(15px,2vw,19px)] tracking-tight text-muted-foreground">One workspace for you and your agents.</p>
        <Button className="mt-8 h-8 gap-2 rounded-full px-4 text-[13px]" disabled={intro} onClick={start}>Get started <ArrowRight /></Button>
      </div>
    </section>
  );
}
