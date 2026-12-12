import React, { useEffect, useMemo, useRef, useState } from "react";
import ReactDOM from "react-dom/client";

import TurnBlock from "@/components/chat/TurnBlock";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { ChatSessionContext } from "@/hooks/useChatSession";
import { buildTranscript } from "@/lib/transcript";
import type { AgentEvent } from "@/types/events";
import "../App.css";

/// The subagent card (CBN-356) played through the real `buildTranscript` and
/// `TurnBlock`: three agents side by side, one keeping a todo list, a lone
/// agent, and a card whose agents ended badly. Stop works: it ends the lane the
/// way the CLI's own `stopped` completion would.

type Payload = AgentEvent["payload"];
/// `who` names the agent a beat belongs to, so stopping one drops the rest of its script.
type Beat = { wait: number; payload: Payload; agent?: string; who?: string };

const result = (text: string, isError = false) => ({ text, isError, structured: null, exitCode: null, durationMs: null, images: [] });

function script(kind: "three" | "one" | "ended"): Beat[] {
  const beats: Beat[] = [];
  const say = (wait: number, payload: Payload, agent?: string, who = agent) => beats.push({ wait, payload, agent, who });
  const spawn = (id: string, description: string, type: string) =>
    say(250, { type: "tool_call_started", callId: id, name: "Task", toolType: "subagent_spawn", title: null,
      input: { description, subagent_type: type, prompt: `${description}.` }, rawInput: null } as Payload, undefined, id);
  const start = (id: string, description: string, type: string) =>
    say(300, { type: "subagent_started", agentId: `task-${id}`, label: type, description, prompt: null } as Payload, id);
  const step = (id: string, wait: number, text: string, tool: string) =>
    say(wait, { type: "subagent_progress", agentId: `task-${id}`, description: text, lastTool: tool, usage: null } as Payload, id);
  const todos = (id: string, wait: number, items: [string, "pending" | "in_progress" | "completed"][]) =>
    say(wait, { type: "tool_call_started", callId: `${id}-todo-${beats.length}`, name: "TodoWrite", toolType: "other", title: null,
      input: { todos: items.map(([content, status]) => ({ content, status, activeForm: content })) }, rawInput: null } as Payload, id);
  const end = (id: string, wait: number, status: string, tokens: number, text: string, isError = false) => {
    say(wait, { type: "subagent_completed", agentId: `task-${id}`, status, summary: null,
      usage: { totalTokens: tokens } } as unknown as Payload, id);
    say(80, { type: "tool_call_completed", callId: id, result: result(text, isError) } as Payload, undefined, id);
  };
  const msg = (wait: number, text: string) => say(wait, { type: "assistant_text", text } as Payload);
  const done = (text: string) =>
    say(400, { type: "turn_completed", status: "success", stopReason: "end_turn", finalText: text, usage: null,
      durationMs: 30000, head: null, authFailed: false } as Payload);

  if (kind === "one") {
    say(0, { type: "user_message", text: "Find every place the effort ladder is read.", images: [] } as unknown as Payload);
    msg(400, "I'll send an explorer through the harnesses.");
    spawn("a1", "Find effort ladder readers", "Explore");
    start("a1", "Find effort ladder readers", "Explore");
    step("a1", 900, "Searching for effortLadder", "Grep");
    step("a1", 1400, "Reading harness/fx/catalog.rs", "Read");
    step("a1", 1400, "Reading src/lib/effort.ts", "Read");
    end("a1", 1500, "completed", 18400, "Three readers: the guess, the gateway, a live session.");
    msg(300, "Three readers: the guess, the gateway and a live session.");
    done("Three readers: the guess, the gateway and a live session.");
    return beats;
  }

  say(0, { type: "user_message", text: "Rework the pricing page: research competitors, draft new cards, then review the copy.", images: [] } as unknown as Payload);
  msg(400, "I'll split this across three agents working in parallel.");
  spawn("r1", "Research competitor pricing", "general-purpose");
  spawn("d1", "Draft pricing card layouts", "general-purpose");
  spawn("v1", "Review pricing copy", "Explore");
  start("r1", "Research competitor pricing", "general-purpose");
  start("d1", "Draft pricing card layouts", "general-purpose");
  start("v1", "Review pricing copy", "Explore");
  step("r1", 500, "Fetching stripe.com/pricing", "WebFetch");
  todos("d1", 300, [["Read the current cards", "in_progress"], ["Sketch three variants", "pending"], ["Apply spacing tokens", "pending"], ["Write the summary", "pending"]]);
  step("v1", 500, "Reading src/app/pricing/page.tsx", "Read");
  step("d1", 600, "Reading src/components/PricingCard.tsx", "Read");
  step("r1", 1100, "Fetching linear.app/pricing", "WebFetch");
  todos("d1", 900, [["Read the current cards", "completed"], ["Sketch three variants", "in_progress"], ["Apply spacing tokens", "pending"], ["Write the summary", "pending"]]);
  step("d1", 300, "Editing src/components/PricingCard.tsx", "Edit");
  step("v1", 900, "Searching for “per seat”", "Grep");
  if (kind === "ended") {
    end("v1", 900, "failed", 4100, "The Explore agent hit its turn limit.", true);
    step("r1", 600, "Comparing 5 pricing pages", "Read");
    end("d1", 900, "stopped", 9200, "Stopped by the user.");
  } else {
    step("r1", 900, "Comparing 5 pricing pages", "Read");
    end("v1", 1200, "completed", 12800, "Two lines of copy fixed; contrast passes AA.");
    todos("d1", 600, [["Read the current cards", "completed"], ["Sketch three variants", "completed"], ["Apply spacing tokens", "in_progress"], ["Write the summary", "pending"]]);
    step("d1", 300, "Editing src/styles/tokens.css", "Edit");
    todos("d1", 1400, [["Read the current cards", "completed"], ["Sketch three variants", "completed"], ["Apply spacing tokens", "completed"], ["Write the summary", "in_progress"]]);
    end("d1", 1400, "completed", 31200, "Three card variants, tokens applied.");
  }
  step("r1", 700, "Writing the brief", "Write");
  end("r1", 1500, "completed", 22700, "Brief written: three patterns worth borrowing.");
  msg(300, "All three are back: a brief, three card variants and a copy pass.");
  done("All three are back: a brief, three card variants and a copy pass.");
  return beats;
}

const offsets = (beats: Beat[]) => {
  let at = 0;
  return beats.map((beat) => (at += beat.wait));
};

function Demo() {
  const [kind, setKind] = useState<"three" | "one" | "ended">("three");
  const beats = useMemo(() => script(kind), [kind]);
  const at = useMemo(() => offsets(beats), [beats]);
  const [shown, setShown] = useState(beats.length);
  const [playing, setPlaying] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const [log, setLog] = useState("Click a lane, or Stop");
  // Stops land between beats: the beat count they followed, and their events.
  const [stops, setStops] = useState<{ after: number; who: string; events: Payload[] }[]>([]);
  const base = useRef(Date.now() - at[at.length - 1]);

  useEffect(() => {
    if (!playing || shown >= beats.length) return setPlaying(false);
    const timer = setTimeout(() => setShown((s) => s + 1), beats[shown].wait);
    return () => clearTimeout(timer);
  }, [playing, shown, beats]);

  const reset = (next = kind) => {
    setKind(next);
    setStops([]);
    setPlaying(false);
    const b = script(next);
    const o = offsets(b);
    setShown(b.length);
    base.current = Date.now() - o[o.length - 1];
  };
  const play = () => {
    setStops([]);
    setShown(1);
    setPlaying(true);
    base.current = Date.now();
  };

  const stopped = new Set(stops.map((s) => s.who));
  const raw: { payload: Payload; agent?: string; ts: number }[] = [];
  for (let i = 0; i < shown; i++) {
    const beat = beats[i];
    const stop = stops.find((s) => s.who === beat.who);
    if (!(stop && i >= stop.after)) raw.push({ payload: beat.payload, agent: beat.agent, ts: base.current + at[i] });
    for (const s of stops) {
      if (s.after !== i + 1) continue;
      s.events.forEach((payload, j) => raw.push({ payload, agent: j === 0 ? s.who : undefined, ts: base.current + at[i] + 1 }));
    }
  }
  const events = raw.map(({ payload, agent, ts }, i): AgentEvent => ({
    id: `e${i}`, sessionId: "demo", harness: "claude_code", seq: i, ts: new Date(ts).toISOString(), turnId: null,
    subagent: agent ? { id: agent, label: null } : null, payload,
  }) as AgentEvent);
  const running = !events.some((e) => e.payload.type === "turn_completed");
  const t = buildTranscript(events, running);

  const stopTask = (taskId: string) => {
    const who = taskId.replace(/^task-/, "");
    if (stopped.has(who)) return;
    setLog(`stop_task ${taskId}`);
    setStops((prev) => [...prev, { after: shown, who, events: [
      { type: "subagent_completed", agentId: taskId, status: "stopped", summary: null, usage: null } as Payload,
      { type: "tool_call_completed", callId: who, result: result("Stopped by the user.") } as Payload,
    ] }]);
  };

  return (
    <div className="flex min-h-screen flex-col gap-5 bg-background p-6 pb-40 text-foreground">
      <DemoThemeBar />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={play}>Play</Button>
        <Button size="sm" variant="secondary" onClick={() => reset()}>Finished</Button>
        <Button size="sm" variant={kind === "three" ? "default" : "secondary"} onClick={() => reset("three")}>Three agents</Button>
        <Button size="sm" variant={kind === "one" ? "default" : "secondary"} onClick={() => reset("one")}>One agent</Button>
        <Button size="sm" variant={kind === "ended" ? "default" : "secondary"} onClick={() => reset("ended")}>Failed and stopped</Button>
        <Button size="sm" variant="secondary" onClick={() => setNarrow((n) => !n)}>{narrow ? "Narrow (360px)" : "Full width"}</Button>
        <input type="range" min={1} max={beats.length} value={shown} className="w-64"
          onChange={(e) => { setPlaying(false); setShown(Number(e.target.value)); }} />
        <span className="text-xs tabular-nums text-muted-foreground">{shown} / {beats.length} · {running ? "running" : "finished"}</span>
        <span className="text-xs text-muted-foreground" data-log>{log}</span>
      </div>
      <ChatSessionContext.Provider value={{ sessionId: "demo", cwd: "/Users/demo/carbon" }}>
        <div className={narrow ? "w-[360px]" : "mx-auto flex w-full max-w-3xl flex-col gap-6"}>
          {t.turns.map((turn) => (
            <TurnBlock key={turn.key} turn={turn} subagentById={t.subagentById} resultByCallId={t.resultByCallId}
              editsByCallId={t.editsByCallId} onOpenSubagent={(id) => setLog(`Opened the panel on ${id}`)}
              onStopTask={stopTask} onOpenSession={() => {}} />
          ))}
        </div>
      </ChatSessionContext.Provider>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>
      <Demo />
    </TooltipProvider>
  </React.StrictMode>,
);
