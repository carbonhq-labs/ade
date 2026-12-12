import type { CSSProperties } from "react";

import type { MarkState } from "@/components/Orb";

import "./grid-mark.css";

const DURATION: Record<MarkState, number> = {
  idle: 1,
  working: 1.4,
  reasoning: 2.4,
  searching: 1.8,
  background: 6,
  retrying: 1.6,
  compacting: 1.8,
  waiting: 2.6,
};

/// Outer cells clockwise from the top-left, so background's lit cell walks the rim.
const RIM = [0, 1, 2, 5, 8, 7, 6, 3];

/// Exploration B for CBN-173: a 3×3 lattice of atoms, the cross-section of a
/// crystal. Same props and states as RingMark, CSS animation only.
export default function GridMark({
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
  return (
    <svg
      viewBox="-12 -12 24 24"
      className={["gm", `gm-${state}`, paused && "gm-paused"].filter(Boolean).join(" ")}
      style={{ width: size, height: size, "--gm-d": `${DURATION[state] / speed}s` } as CSSProperties}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {Array.from({ length: 9 }, (_, i) => {
        const r = Math.floor(i / 3);
        const c = i % 3;
        const style = {
          "--x": (c - 1) * 7.5,
          "--y": (r - 1) * 7.5,
          "--diag": r + c,
          "--col": c,
          "--rim": RIM.indexOf(i),
        } as CSSProperties;
        const parity = (r + c) % 2 ? "odd" : "even";
        return (
          <g key={i} className={`gm-cell gm-${parity}${i === 4 ? " gm-centre" : ""}`} style={style}>
            <circle r={2.6} />
          </g>
        );
      })}
    </svg>
  );
}
