import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import LiveComposer from "./composerVariants/LiveComposer";
import { sessions } from "./composerVariants/fixtures";
import FloatingComposer from "@/components/chat/FloatingComposer";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { Harness } from "@/types/events";
import "../App.css";

const item = { ...sessions[0], title: "Add hardcore game mode" };

const LINES = [
  "I’ll trace how /game starts a run, handles lives and traps, and records a finish.",
  "I found the existing five-floor route and run timer. Hardcore will use the same route with extra traps.",
  "The mode is wired through the title screen, HUD, and results.",
  "The full Hardcore route cleared all five floors in 1:45 with one life.",
];

const frame = () => new Promise((r) => requestAnimationFrame(r));

/// Drags the card's top-left corner up and left with synthetic pointer
/// events, since `carbon browser` has no drag verb, and reports both sizes.
async function resizeCheck(): Promise<string> {
  const card = document.querySelector<HTMLElement>('section[aria-label="Composer"]');
  const corner = card?.querySelector<HTMLElement>(".cursor-nwse-resize");
  if (!card || !corner) return "no card on screen";
  const before = card.getBoundingClientRect();
  const r = corner.getBoundingClientRect();
  const x = r.left + 4;
  const y = r.top + 4;
  const ev = (type: string, cx: number, cy: number) =>
    new PointerEvent(type, { bubbles: true, clientX: cx, clientY: cy, button: 0, pointerId: 1 });
  corner.dispatchEvent(ev("pointerdown", x, y));
  for (let i = 1; i <= 5; i++) {
    window.dispatchEvent(ev("pointermove", x - 40 * i, y - 30 * i));
    await frame();
  }
  window.dispatchEvent(ev("pointerup", x - 200, y - 150));
  await frame();
  await frame();
  const after = card.getBoundingClientRect();
  const size = (b: DOMRect) => `${Math.round(b.width)}×${Math.round(b.height)}`;
  return `before ${size(before)} after ${size(after)}`;
}

function Demo() {
  const [busy, setBusy] = useState(false);
  const [atom, setAtom] = useState(false);
  const [harness, setHarness] = useState<Harness>(item.harness);
  const [title, setTitle] = useState(item.title);
  const [pinned, setPinned] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const note = (line: string) => setLog((l) => [line, ...l].slice(0, 6));

  return (
    <div className="flex h-screen flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <DemoThemeBar />
        <Button size="sm" variant="secondary" onClick={() => setBusy(!busy)}>{busy ? "Stop turn" : "Start turn"}</Button>
        <Button size="sm" variant="secondary" onClick={() => setNarrow(!narrow)}>{narrow ? "Wide column" : "Narrow column"}</Button>
        <Button size="sm" variant="secondary" disabled={fresh} aria-pressed={atom} onClick={() => setAtom(!atom)}>Atom</Button>
        <Button size="sm" variant="secondary" onClick={() => setFresh(!fresh)}>{fresh ? "Session" : "New task"}</Button>
        <Button size="sm" variant="secondary" onClick={() => void resizeCheck().then(note)}>Run resize check</Button>
        <output aria-label="Last action" className="text-ui text-muted-foreground">{log[0]}</output>
      </div>
      {/* Stands in for the Files tab: a column the card floats over. */}
      <div
        className="content-backdrop relative ml-auto min-h-0 w-full flex-1 overflow-hidden rounded-lg border border-hairline"
        style={{ maxWidth: narrow ? 360 : undefined }}
      >
        <pre className="h-full overflow-auto p-4 font-mono text-xs text-muted-foreground">
          {Array.from({ length: 80 }, (_, i) => `${String(i + 1).padStart(3)}  const floor${i} = buildFloor(${i}, { traps: hardcore ? 3 : 1 });`).join("\n")}
        </pre>
        <FloatingComposer
          item={fresh ? null : { ...item, title, pinned, harness }}
          title={atom ? "Atlas" : undefined}
          goToChat={fresh ? undefined : () => note("Opened chat")}
          busy={!fresh && busy}
          actions={atom ? undefined : {
            onRename: (t) => { setTitle(t); note(`renamed to ${t}`); },
            onSetFlags: (f) => { if (f.pinned !== undefined) setPinned(f.pinned); note(`flags ${JSON.stringify(f)}`); },
            onFork: (w) => note(`fork ${w ? "worktree" : "here"}`),
            onDelete: () => note("delete"),
          }}
          transcript={() => (
            <div className="h-full overflow-y-auto px-5 py-4 text-prompt">
              {Array.from({ length: 6 }, (_, i) => LINES.map((l, j) => <p key={`${i}-${j}`} className="mb-3">{l}</p>))}
            </div>
          )}
          composer={
            <LiveComposer layout="current" floating atomName={atom && !fresh ? "Atlas" : undefined}
              initialHarness={harness} state={fresh ? "new" : busy ? "busy" : "idle"} onAgentChange={setHarness}
              changeState={next => { setFresh(next === "new"); setBusy(next === "busy"); }} />
          }
        />
      </div>
    </div>
  );
}

const root = ReactDOM.createRoot(document.getElementById("root")!);
if (import.meta.hot) import.meta.hot.dispose(() => root.unmount());
root.render(
  <React.StrictMode>
    <TooltipProvider>
      <Demo />
    </TooltipProvider>
  </React.StrictMode>,
);
