import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ArrowUpRight, Check, Pause, Play, RotateCcw } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import LogoOrb from "@/components/LogoOrb";
import { ActivityDots, chooseMotion, useMotion } from "@/components/workspace/marks/ActivityDots";
import { motions, type DotState } from "@/components/workspace/marks/dotMotions";
import "../App.css";

function Options({ state, paused }: { state: DotState; paused: boolean }) {
  const selected = useMotion(state);
  return <fieldset className="grid grid-cols-2 items-center gap-2 border-t border-border/60 py-2 md:grid-cols-[1fr_repeat(4,1.2fr)]">
    <legend className="sr-only">{state}</legend>
    <div className="col-span-2 flex items-center gap-3 font-medium capitalize md:col-span-1">
      <ActivityDots state={state} motion={selected} paused={paused} />
      {state}
    </div>
    {motions[state].map(motion => <label key={motion.name}
      className="flex min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-transparent px-2 py-2 text-muted-foreground transition-colors hover:bg-foreground/5 has-checked:border-border has-checked:bg-foreground/8 has-checked:text-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring lg:gap-3 lg:px-3">
      <input className="sr-only" type="radio" name={state} value={motion.name}
        checked={motion === selected} onChange={() => chooseMotion(state, motion)} />
      <ActivityDots state={state} motion={motion} size={22} paused={paused} />
      <span>{motion.name}</span>
      <Check aria-hidden className={`size-3.5 ml-auto shrink-0 ${motion === selected ? "" : "invisible"}`} />
    </label>)}
  </fieldset>;
}

function Gallery() {
  const [paused, setPaused] = useState(false);
  return <main className="mx-auto max-w-5xl px-5 py-8 text-ui">
    <header className="mb-5 flex flex-wrap items-center gap-2">
      <h1 className="mr-auto flex items-center gap-3 text-xl font-medium tracking-tight">
        <LogoOrb state="idle" size={24} />Activity dots
      </h1>
      <Button variant="ghost" size="sm" onClick={() => setPaused(!paused)}>
        {paused ? <><Play />Play</> : <><Pause />Pause</>}
      </Button>
      <Button variant="ghost" size="sm" onClick={() => chooseMotion()}><RotateCcw />Reset</Button>
      <a className={buttonVariants({ size: "sm" })} href="./new-task-home.html?stream" target="_blank" rel="noreferrer">
        Open live thread<ArrowUpRight />
      </a>
    </header>
    <p className="mb-4 text-muted-foreground">
      The fourth option in each row uses the original transparent fade. Pick a motion to see it at actual size beside the state and in the live demo.
    </p>
    {(Object.keys(motions) as DotState[]).map(state => <Options key={state} state={state} paused={paused} />)}
  </main>;
}

const root = createRoot(document.getElementById("root")!);
root.render(<Gallery />);
import.meta.hot?.dispose(() => root.unmount());
