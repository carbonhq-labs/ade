import { Orb as ThinkingOrb } from "@yogesharc/thinking-orbs";
import React, { useState, type CSSProperties } from "react";
import ReactDOM from "react-dom/client";

import { Orb as LatticeOrb, type LatticeVariant } from "@/components/aicss/Orb";
import Orb, { type MarkState } from "@/components/Orb";
import { TooltipProvider } from "@/components/ui/tooltip";
import AtomMark from "@/demo/marks/AtomMark";
import GridMark from "@/demo/marks/GridMark";
import RingMark from "@/demo/marks/RingMark";
import PixelMark from "@/demo/marks/PixelMark";
import DemoThemeBar from "@/demo/ThemeBar";
import "../App.css";

/// The activity mark beside the dotted orb it replaced, per state: the logo orb
/// the app ships (CBN-222), the AICSS orb before it (CBN-173) and the
/// explorations that lost to that, at 20px (most sites), 16px (tabs) and 56px to
/// judge the motion itself.
type MarkProps = { state: MarkState; size: number; speed: number; paused: boolean };

/// What the app drew for each state while the AICSS lattice was the mark.
const LATTICE: Record<MarkState, LatticeVariant> = {
  working: "S3",
  reasoning: "S1",
  searching: "S4",
  compacting: "S2",
  background: "S5",
  waiting: "S1",
  retrying: "S2",
  idle: "S1",
};

const MARKS: { id: string; name: string; Mark: (p: MarkProps) => React.ReactNode }[] = [
  { id: "logo", name: "G · Logo orb (in the app)", Mark: (p) => <Orb {...p} /> },
  { id: "ring", name: "A · Ring", Mark: (p) => <RingMark {...p} /> },
  { id: "lattice", name: "B · Lattice", Mark: (p) => <GridMark {...p} /> },
  { id: "atom", name: "C · Atom", Mark: (p) => <AtomMark {...p} /> },
  { id: "pixel", name: "D · Pixel", Mark: (p) => <PixelMark family="pixel" {...p} /> },
  { id: "bars", name: "E · Bars", Mark: (p) => <PixelMark family="bars" {...p} /> },
  {
    id: "aicss",
    name: "F · AICSS",
    Mark: ({ state, size }) => (
      <LatticeOrb variant={LATTICE[state]} size={size} style={{ "--orb-fg": "currentColor" } as CSSProperties} />
    ),
  },
];

const STATES: { state: MarkState; where: string }[] = [
  { state: "working", where: "Sidebar, crew, home cards, tabs, the transcript wait" },
  { state: "reasoning", where: "A reasoning block while it streams" },
  { state: "compacting", where: "Compacting context" },
  { state: "searching", where: "Reconnecting; the agent's browser tab" },
  { state: "background", where: "Background tasks still running" },
  { state: "waiting", where: "Auto-continue countdown" },
  { state: "retrying", where: "API retry" },
  { state: "idle", where: "Not used yet; the resting frame" },
];

function Demo() {
  const [speed, setSpeed] = useState(1);
  const [paused, setPaused] = useState(false);

  return (
    <div className="mx-auto flex max-w-[90rem] flex-col gap-6 p-8 text-ui">
      <DemoThemeBar />
      <div>
        <h1 className="text-lg font-semibold">Activity mark</h1>
        <p className="text-muted-foreground">
          One motion per state. G, the logo's own pixels, is what the app draws; F is the AICSS lattice it replaced; A to E are explorations, D and E after loaders.wtf.
        </p>
      </div>

      <div className="flex items-center gap-4">
        <label className="flex items-center gap-2">
          Speed
          <input type="range" min={0.25} max={3} step={0.25} value={speed} onChange={(e) => setSpeed(+e.target.value)} />
          <span className="w-10 tabular-nums text-muted-foreground">{speed}×</span>
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} />
          Paused
        </label>
      </div>

      <div className="overflow-x-auto"><div className="w-max">
      <div className="grid grid-cols-[10rem_3rem_repeat(7,11rem)] items-center gap-x-4 text-muted-foreground text-xs">
        <span>State</span>
        <span>Old</span>
        {MARKS.map((m) => (
          <span key={m.id} className="font-medium text-foreground">{m.name}</span>
        ))}
      </div>

      <ul className="-mt-4 flex flex-col divide-y divide-border">
        {STATES.map(({ state, where }) => (
          <li
            key={state}
            className="grid grid-cols-[10rem_3rem_repeat(7,11rem)] items-center gap-x-4 py-4"
            data-state={state}
          >
            <div className="min-w-0">
              <div className="font-medium capitalize">{state}</div>
              <div className="text-muted-foreground text-xs">{where}</div>
            </div>
            <ThinkingOrb state={state} size={20} speed={speed} paused={paused} className="shrink-0 text-muted-foreground" />
            {MARKS.map(({ id, Mark }) => (
              <div key={id} className="flex items-center gap-3 text-foreground" data-mark={id}>
                <Mark state={state} size={56} speed={speed} paused={paused} />
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-2">
                    <Mark state={state} size={20} speed={speed} paused={paused} />
                    <span className="shimmer-text text-chat">Working</span>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <Mark state={state} size={16} speed={speed} paused={paused} />
                    <span className="text-muted-foreground">Tab</span>
                  </div>
                </div>
              </div>
            ))}
          </li>
        ))}
      </ul>
        </div>
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <TooltipProvider>
      <Demo />
    </TooltipProvider>
  </React.StrictMode>,
);
