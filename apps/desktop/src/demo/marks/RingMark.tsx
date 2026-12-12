import type { CSSProperties } from "react";

import type { MarkState } from "@/components/Orb";

import "./ring-mark.css";

/// Base cycle per state in seconds, divided by `speed`.
const DURATION: Record<MarkState, number> = {
  idle: 1,
  working: 1.2,
  reasoning: 2.4,
  searching: 2.4,
  background: 8,
  retrying: 1.6,
  compacting: 1.8,
  waiting: 2.6,
};

const R = 7.25;
const ATOMS = Array.from({ length: 6 }, (_, k) => {
  const a = ((-90 + 60 * k) * Math.PI) / 180;
  return { k, x: R * Math.cos(a), y: R * Math.sin(a) };
});
const RING = ATOMS.map((p) => `${p.x},${p.y}`).join(" ");

/// The inner line of a double bond on edge k, pulled toward the centre so it
/// reads as the second stroke of a benzene ring.
function innerBond(k: number) {
  const a = ATOMS[k];
  const b = ATOMS[(k + 1) % 6];
  const pull = 0.68;
  const trim = 0.2;
  const ax = a.x * pull, ay = a.y * pull, bx = b.x * pull, by = b.y * pull;
  return {
    x1: ax + (bx - ax) * trim,
    y1: ay + (by - ay) * trim,
    x2: bx + (ax - bx) * trim,
    y2: by + (ay - by) * trim,
  };
}

/// Exploration A for CBN-173, the app's mark for a while: a six-atom carbon ring that moves differently per
/// state. Drawn in `currentColor` with CSS animations only, so it costs no
/// JavaScript per frame and reduced motion stops it in CSS.
export default function RingMark({
  state = "idle",
  size = 20,
  speed = 1,
  paused = false,
  label,
  className,
}: {
  state?: MarkState;
  variant?: string;
  size?: number;
  speed?: number;
  paused?: boolean;
  label?: string;
  className?: string;
}) {
  const style = {
    width: size,
    height: size,
    "--cm-d": `${DURATION[state] / speed}s`,
  } as CSSProperties;

  return (
    <svg
      viewBox="-12 -12 24 24"
      className={["cm", `cm-${state}`, paused && "cm-paused", className].filter(Boolean).join(" ")}
      style={style}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <g className="cm-body">
        <polygon className="cm-ring" points={RING} vectorEffect="non-scaling-stroke" />

        {[0, 1, 2, 3, 4, 5].map((k) => {
          const b = innerBond(k);
          return <line key={k} className={`cm-double cm-double-${k % 2 ? "b" : "a"}`} {...b} />;
        })}

        <circle className="cm-core" r={2.5} />

        {ATOMS.map(({ k, x, y }) => (
          <g key={k} className="cm-atom" style={{ "--x": x, "--y": y, "--k": k } as CSSProperties}>
            <circle className="cm-dot" r={2.5} />
          </g>
        ))}

        <g className="cm-lens">
          <circle cx={0} cy={-R} r={4.1} />
        </g>
      </g>
    </svg>
  );
}
