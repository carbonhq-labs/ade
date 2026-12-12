"use client";

import { useEffect, useState } from "react";
import { Check, CircleStop, GitBranch, MoreHorizontal } from "lucide-react";

import { AssistantText, Composer, ToolGroup, Transcript, Turn, UserBubble } from "@/components/app/Chat";
import Orb from "@/components/app/Orb";
import Sidebar, { GroupBreak, ProjectRow, SessionRow } from "@/components/app/Sidebar";
import { AddTab, ChatIcon, ItemTab } from "@/components/app/Tabs";
import { cx } from "@/components/app/Window";
import { ClaudeGlyph } from "@/components/ClaudeGlyph";
import { FeatureWindow, type Navigate } from "./FeatureWindow";

type Lane = { title: string; color: string; steps: number; tokens: string; seconds: number };
const LANES: Lane[] = [
  { title: "Research competitor pricing", color: "#e0873a", steps: 1, tokens: "22.7k", seconds: 14 },
  { title: "Draft pricing card layouts", color: "#f0a030", steps: 4, tokens: "31.2k", seconds: 12 },
  { title: "Review pricing copy", color: "#9b6cf0", steps: 1, tokens: "12.8k", seconds: 8 },
];

type Member = { id: string; title: string; shape: "circle" | "square" | "drop"; color: string; branch: string; ask?: string; reply: string };
const MEMBERS: Member[] = [
  { id: "cards", title: "Build the new pricing cards", shape: "square", color: "#4ea7fc", branch: "worktree-calm-owl",
    reply: "The three cards are in, with the yearly toggle. Screenshots are in the PR." },
  { id: "copy", title: "Rewrite the plan descriptions", shape: "circle", color: "#4cb782", branch: "worktree-brisk-jade",
    ask: "Keep “Free forever” on the first card, or say “Free and open source”?", reply: "Rewrote all three descriptions; each fits on two lines now." },
  { id: "tests", title: "Add visual tests for the pricing page", shape: "drop", color: "#f2c94c", branch: "worktree-quiet-fen",
    reply: "Four snapshot tests, light and dark. All pass." },
];

const PLAY_MS = 9000;

/// Crew: one chat fans work out, to subagents inside its turn and to whole
/// sessions in their own worktrees. `active` restarts the run each time the
/// chapter comes on screen.
export function CrewFeature({ onNavigate, active }: { onNavigate: Navigate; active: boolean }) {
  const [elapsed, setElapsed] = useState(0);
  const [stopped, setStopped] = useState(false);
  const [selected, setSelected] = useState("parent");
  const [answered, setAnswered] = useState(false);

  useEffect(() => {
    if (!active) return;
    setElapsed(0);
    setStopped(false);
    setSelected("parent");
    setAnswered(false);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { setElapsed(PLAY_MS); return; }
    const start = performance.now();
    const t = setInterval(() => {
      const now = performance.now() - start;
      setElapsed(Math.min(now, PLAY_MS));
      if (now >= PLAY_MS) clearInterval(t);
    }, 100);
    return () => clearInterval(t);
  }, [active]);

  const progress = (lane: Lane) => Math.min(1, elapsed / (lane.seconds * (PLAY_MS / 15)));
  const done = elapsed >= PLAY_MS;
  // Crew members run on past the subagents; the copy one waits on a question.
  const memberState = (member: Member) => member.ask && !answered ? "asking" : done && (member.id !== "tests" || answered) ? "done" : "working";
  const member = MEMBERS.find((item) => item.id === selected);
  const title = member?.title ?? "Rework the pricing page";

  return (
    <FeatureWindow place="home" onNavigate={onNavigate}
      tabs={<><ItemTab icon={<ChatIcon />} label={`carbon / ${title}`} active /><AddTab /></>}
      sidebar={
        <Sidebar onNewTask={() => onNavigate("home")}>
          <ProjectRow name="carbon" />
          <SessionRow nested title="Rework the pricing page" active={selected === "parent"} onClick={() => setSelected("parent")} trailing={done ? "now" : <Orb />} opens />
          {MEMBERS.map((item, i) => {
            const state = memberState(item);
            return (
              <SessionRow key={item.id} nested depth={1} guides={[i < MEMBERS.length - 1]} title={item.title} active={selected === item.id}
                unread={state === "asking" ? "command" : undefined} onClick={() => setSelected(item.id)}
                trailing={state === "working" ? <Orb /> : state === "done" ? "now" : "1m"} />
            );
          })}
          <SessionRow nested title="Fix PR panel comments" trailing="2h" />
          <GroupBreak tight />
          <ProjectRow name="carbonhq.sh" />
          <SessionRow nested title="Add app speedrun" trailing="5h" />
        </Sidebar>
      }
      main={
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            <Transcript>
              {member ? (
                <Turn>
                  <p className="text-ui text-muted-foreground">Started by “Rework the pricing page” · {member.branch}</p>
                  <UserBubble>{member.title}. Work in your own worktree and send me a summary when you are done.</UserBubble>
                  <ToolGroup label="11 tool calls · 3 files changed" />
                  {memberState(member) === "asking" ? (
                    <div className="rounded-xl border border-accent-command/40 bg-card px-4 py-3 text-chat">
                      <p className="mb-2">{member.ask}</p>
                      <div className="flex gap-2">
                        {["Free and open source", "Free forever"].map((label) => (
                          <button key={label} type="button" onClick={() => setAnswered(true)} className="rounded-lg border border-border px-3 py-1.5 text-ui hover:bg-accent">{label}</button>
                        ))}
                      </div>
                    </div>
                  ) : memberState(member) === "working" ? <Orb /> : <AssistantText>{member.reply}</AssistantText>}
                </Turn>
              ) : (
                <Turn>
                  <UserBubble>Rework the pricing page: research competitors, draft new cards, then review the copy. Hand the build to the crew.</UserBubble>
                  <AssistantText>I&apos;ll split the research across three agents, then start a session each for the cards, the copy and the tests.</AssistantText>
                  <SubagentCard elapsed={elapsed} stopped={stopped} progress={progress} onStop={() => setStopped(true)} />
                  {(done || stopped) && <AssistantText>The research is back. Three crew sessions are building from it; you&apos;ll find them in the summary on the right.</AssistantText>}
                </Turn>
              )}
            </Transcript>
            <Composer placeholder="Follow-up. @files. /skills. &tasks." mic agent={<ClaudeGlyph className="size-3.5" />} model="Opus 5.5" effort="High" mode="Auto" context={0.27} />
          </div>
          <aside aria-label="Pinned summary" className="flex w-80 shrink-0 flex-col border-l border-hairline bg-surface-frame/50 text-xs">
            <div className="flex items-center justify-between px-4 pt-3 pb-1"><span className="text-muted-foreground">carbon</span><MoreHorizontal className="size-4 text-muted-foreground" /></div>
            <div className="flex min-h-8 items-center gap-2.5 px-4 text-foreground/80"><GitBranch className="size-4 text-muted-foreground" />{member?.branch ?? "worktree-pricing-rework"}</div>
            <section aria-label="Crew" className="mt-2 border-t border-border/65 px-2 py-2">
              <h3 className="mb-1 flex min-h-6 items-center justify-between px-2.5 text-muted-foreground">Crew<span>{MEMBERS.filter((item) => memberState(item) === "done").length}/{MEMBERS.length}</span></h3>
              {MEMBERS.map((item) => {
                const state = memberState(item);
                return (
                  <button key={item.id} type="button" onClick={() => setSelected(item.id)}
                    className={cx("flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left hover:bg-accent", selected === item.id && "bg-accent")}>
                    <CrewFace shape={item.shape} color={item.color} sleeping={state === "done"} />
                    <span className={cx("min-w-0 flex-1 truncate", state === "asking" && "text-accent-command", state === "done" && "text-accent-add")}>{item.title}</span>
                    <span className="flex size-5 shrink-0 items-center justify-center">
                      {state === "working" ? <Orb size={14} /> : state === "asking" ? <span className="size-1.5 rounded-full bg-accent-command" /> : <Check className="size-3.5 text-accent-add" />}
                    </span>
                  </button>
                );
              })}
            </section>
            <section className="border-t border-border/65 px-2 py-2">
              <h3 className="mb-1 flex min-h-6 items-center justify-between px-2.5 text-muted-foreground">Subagents<span>{LANES.filter((lane) => progress(lane) >= 1).length}/{LANES.length}</span></h3>
              <div className="flex items-center gap-2.5 px-2.5 py-1 text-foreground/80">
                <span className="flex -space-x-1">{LANES.map((lane) => <Halftone key={lane.title} color={lane.color} size={18} />)}</span>
                {stopped ? "Stopped" : done ? `${LANES.length} done` : "Running"}
              </div>
            </section>
            <section className="border-t border-border/65 px-4 py-3">
              <h3 className="mb-1 text-muted-foreground">Context window</h3>
              <div className="flex justify-between"><span>27% used</span><span className="text-muted-foreground">54k / 200k</span></div>
              <div className="mt-1.5 h-1.5 rounded-full bg-muted"><div className="h-full w-[27%] rounded-full bg-[#4f8fe8]" /></div>
            </section>
          </aside>
        </div>
      }
    />
  );
}

/// Back-to-back subagent spawns, one card with a lane each, as `SubagentCard` draws it.
function SubagentCard({ elapsed, stopped, progress, onStop }: { elapsed: number; stopped: boolean; progress: (lane: Lane) => number; onStop: () => void }) {
  const finished = LANES.every((lane) => progress(lane) >= 1);
  const steps = LANES.reduce((sum, lane) => sum + Math.round(progress(lane) * lane.steps), 0);
  const total = LANES.reduce((sum, lane) => sum + lane.steps, 0);
  const clock = `0:${String(Math.min(14, Math.round(elapsed / (PLAY_MS / 15)))).padStart(2, "0")}`;
  return (
    <div className="rounded-xl border border-border bg-card/70 p-3">
      <div className="mb-2 flex items-center gap-2 px-1 text-ui">
        {finished ? <Check className="size-3.5 text-accent-add" /> : stopped ? <CircleStop className="size-3.5 text-muted-foreground" /> : <Orb size={14} />}
        <span className="font-medium">{finished ? "3 agents finished" : stopped ? "3 agents stopped" : "3 agents working"}</span>
        <span className="text-muted-foreground">{clock} · {steps} of {total} steps</span>
        {!finished && !stopped && <button type="button" onClick={onStop} className="ml-auto rounded-md px-2 py-0.5 text-muted-foreground hover:bg-accent hover:text-foreground">Stop</button>}
      </div>
      {LANES.map((lane) => {
        const p = progress(lane);
        const laneDone = p >= 1;
        return (
          <div key={lane.title} className="flex items-center gap-3 rounded-lg px-1 py-1.5">
            <Halftone color={lane.color} size={32} />
            <span className="w-56 min-w-0">
              <span className="block truncate text-ui">{lane.title}</span>
              <span className="block text-xs text-muted-foreground">{laneDone ? `Finished in 0:${String(lane.seconds).padStart(2, "0")} · ${lane.tokens} tokens` : stopped ? "Stopped" : "Working…"}</span>
            </span>
            <span className="flex flex-1 gap-1">
              {Array.from({ length: lane.steps }, (_, i) => (
                <span key={i} className="h-1 flex-1 overflow-hidden rounded-full bg-muted">
                  <span className="block h-full rounded-full transition-[width] duration-150" style={{ background: lane.color, width: `${Math.max(0, Math.min(1, p * lane.steps - i)) * 100}%` }} />
                </span>
              ))}
            </span>
            <span className={cx("flex h-6 w-16 items-center justify-center gap-1 rounded-md text-xs", laneDone ? "bg-accent-add/15 text-accent-add" : "text-muted-foreground")}>
              {laneDone ? <><Check className="size-3" />Done</> : stopped ? "Stopped" : `${Math.round(p * 100)}%`}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/// A subagent's face: a halftone square of dots in its colour.
function Halftone({ color, size }: { color: string; size: number }) {
  return (
    <svg viewBox="0 0 10 10" width={size} height={size} aria-hidden className="shrink-0 rounded-md bg-black/30">
      {Array.from({ length: 16 }, (_, i) => {
        const x = 2 + (i % 4) * 2, y = 2 + Math.floor(i / 4) * 2;
        const r = 0.45 + 0.4 * (1 - Math.hypot(x - 5, y - 5) / 5);
        return <circle key={i} cx={x} cy={y} r={r} fill={color} />;
      })}
    </svg>
  );
}

/// A crew session's face: one flat shape with pill eyes, shut once it is done.
function CrewFace({ shape, color, sleeping }: { shape: Member["shape"]; color: string; sleeping: boolean }) {
  const body = shape === "circle" ? <circle cx="10" cy="10" r="8" fill={color} />
    : shape === "square" ? <rect x="2.5" y="2.5" width="15" height="15" rx="4.5" fill={color} />
    : <path d="M10 2c4 4.5 7 7.7 7 10.5a7 7 0 0 1-14 0C3 9.7 6 6.5 10 2Z" fill={color} />;
  return (
    <svg viewBox="0 0 20 20" className="size-5 shrink-0" aria-hidden>
      {body}
      {sleeping
        ? <path d="M6.5 11h2.5M11 11h2.5" stroke="#111" strokeWidth="1.3" strokeLinecap="round" />
        : <><rect x="7" y="8" width="1.8" height="4" rx="0.9" fill="#111" /><rect x="11.2" y="8" width="1.8" height="4" rx="0.9" fill="#111" /></>}
    </svg>
  );
}
