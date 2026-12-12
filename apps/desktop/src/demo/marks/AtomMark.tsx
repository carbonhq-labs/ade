import { useEffect, useRef, useState, type CSSProperties } from "react";

import type { MarkState } from "@/components/Orb";

import "./atom-mark.css";

const DURATION: Record<MarkState, number> = {
  idle: 1,
  working: 1.4,
  reasoning: 2.2,
  searching: 1.6,
  background: 5,
  retrying: 1.6,
  compacting: 1.8,
  waiting: 3,
};

/// Tilt of each orbit in degrees, per state.
const ORBITS: Record<MarkState, number[]> = {
  idle: [60, -60],
  working: [60, -60],
  reasoning: [0, 60, -60],
  searching: [0],
  background: [30],
  retrying: [60, -60],
  compacting: [60, -60],
  waiting: [60, -60],
};

const RX = 9.5;
const RY = 3.6;
const ORBIT = `M ${-RX} 0 A ${RX} ${RY} 0 1 1 ${RX} 0 A ${RX} ${RY} 0 1 1 ${-RX} 0`;

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(() => {
    const q = matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setReduced(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  return reduced;
}

/// Exploration C for CBN-173: a nucleus with electrons on tilted orbits.
/// Electrons ride SMIL `animateMotion`, the one way to follow an ellipse
/// exactly with no script per frame; CSS cannot stop SMIL, so reduced motion and
/// `paused` are handled here instead.
export default function AtomMark({
  state = "idle",
  size = 20,
  speed = 1,
  paused = false,
  label,
}: {
  state?: MarkState;
  size?: number;
  speed?: number;
  paused?: boolean;
  label?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const reduced = useReducedMotion();
  const still = reduced || state === "idle";
  const d = DURATION[state] / speed;
  const orbits = ORBITS[state];

  useEffect(() => {
    if (paused) ref.current?.pauseAnimations();
    else ref.current?.unpauseAnimations();
  }, [paused]);

  return (
    <svg
      ref={ref}
      viewBox="-12 -12 24 24"
      className={["am", `am-${state}`, paused && "am-paused"].filter(Boolean).join(" ")}
      style={{ width: size, height: size, "--am-d": `${d}s` } as CSSProperties}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <g className="am-shells">
        {orbits.map((tilt, i) => (
          <g key={`${state}-${tilt}`} transform={`rotate(${tilt})`}>
            <path className="am-orbit" d={ORBIT} />
            {still ? (
              <circle className="am-electron" cx={i % 2 ? -RX : RX} r={2.1} />
            ) : (
              <circle className="am-electron" r={2.1}>
                <animateMotion
                  dur={`${d}s`}
                  begin={`${(-d * i) / orbits.length}s`}
                  repeatCount="indefinite"
                  path={ORBIT}
                />
              </circle>
            )}
          </g>
        ))}
      </g>
      <circle className="am-nucleus" r={2.2} />
    </svg>
  );
}
