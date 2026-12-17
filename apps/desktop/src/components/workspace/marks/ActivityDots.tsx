import { memo, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "@/lib/channel";
import { defaultMotions, motions, type DotState, type Motion } from "./dotMotions";
import "./activity-dots.css";

const key = "carbon.thread.activityDots";
type Choices = Partial<Record<DotState, string>>;
const changes = channel<void>();
let choices = readLocalStorage<Choices>(key, {}) ?? {};

function refresh(e: StorageEvent) {
  if (e.key !== key && e.key !== null) return;
  choices = readLocalStorage<Choices>(key, {}) ?? {};
  changes.emit();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", refresh);
  import.meta.hot?.dispose(() => window.removeEventListener("storage", refresh));
}

export function chooseMotion(state?: DotState, motion?: Motion) {
  choices = state && motion ? { ...choices, [state]: motion.name } : {};
  writeLocalStorage(key, choices);
  changes.emit();
}

export function useMotion(state: DotState) {
  const name = useSyncExternalStore(changes.subscribe, () => choices[state]);
  const options = motions[state];
  return options.find(m => m.name === name) ?? options.find(m => m.name === defaultMotions[state])!;
}

export const ActivityDots = memo(function ActivityDots({ state, motion, size = 11, paused, speed = 1, label }: {
  state: DotState; motion: Motion; size?: number; paused?: boolean; speed?: number; label?: string;
}) {
  const strip = useRef<SVGSVGElement>(null);
  const { frames, ms, fade } = motion;
  const duration = ms / speed;
  const rows = fade ? 1 : frames.length;
  // Align the same motion across independently mounted rows and timers.
  useLayoutEffect(() => {
    if (paused) return;
    for (const animation of strip.current?.getAnimations({ subtree: true }) ?? []) {
      animation.startTime = 0;
    }
  }, [motion, paused, speed]);

  return <span className="thread-matrix" data-motion={motion.name} data-activity={state}
    role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}
    style={{ width: size, height: size }}>
    <svg ref={strip} className={fade ? "dot-trail" : "dot-strip"} viewBox={`0 0 11 ${11 * rows}`} fill="currentColor"
      style={{ height: rows * 100 + "%", animationDuration: duration + "ms",
        animationTimingFunction: "steps(" + rows + ")", animationPlayState: paused ? "paused" : "running" }}>
      {frames.map((frame, i) => {
        const dots = frame.map(cell => <circle key={cell} cx={1 + (cell % 4) * 3}
          cy={1 + Math.floor(cell / 4) * 3 + (fade ? 0 : 11 * i)} r={1} />);
        return fade ? <g key={i} style={{ animationDelay: (i / frames.length - 1) * duration + "ms" }}>{dots}</g> : dots;
      })}
    </svg>
  </span>;
});
