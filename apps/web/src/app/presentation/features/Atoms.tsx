"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUp, Clock, FileText, Settings, X } from "lucide-react";

import { ItemTab, AddTab } from "@/components/app/Tabs";
import { cx } from "@/components/app/Window";
import { AtomAvatar } from "@/components/atoms/AtomAvatar";
import type { AtomLook, AtomPresence } from "@/components/atoms/looks";
import { AtomsSidebar, BOARD_CHANNELS } from "./AtomsSidebar";
import { FeatureWindow, type Navigate } from "./FeatureWindow";

type Task = { title: string; state: string; tone: "wait" | "done" | "run" };
type Atom = {
  id: string; name: string; role: string; look: AtomLook; presence?: AtomPresence; favorite?: boolean; needsYou?: boolean;
  routines: { name: string; when: string }[]; tasks: Task[]; memory: string[]; reply: string;
};

export const ATOMS: Atom[] = [
  { id: "atlas", name: "Atlas", role: "Ships the desktop app", look: "carbon", presence: "blocked", favorite: true, needsYou: true,
    routines: [{ name: "Release check", when: "Weekdays · 09:00" }],
    tasks: [
      { title: "Fix the login redirect loop", state: "Waiting on you · worktree-amber-fox", tone: "wait" },
      { title: "Add retry to the HTTP client", state: "Done, unread · PR open · worktree-calm-bay", tone: "done" },
      { title: "Update the changelog", state: "Running · worktree-tidy-oak", tone: "run" },
    ],
    memory: ["AGENTS.md", "release-notes-style.md", "flaky-tests.md"],
    reply: "On it. I'll open a task in the carbon project and post the PR to atoms/atlas when it's up." },
  { id: "triage", name: "Triage", role: "Watches Linear and GitHub issues", look: "tripod",
    routines: [{ name: "Label new issues", when: "On each message in carbon/triage" }],
    tasks: [{ title: "Label three new issues", state: "Done · 3 labelled", tone: "done" }],
    memory: ["AGENTS.md", "labels.md"], reply: "Noted. New issues get that label from now on." },
  { id: "briefing", name: "Briefing", role: "Writes a morning briefing", look: "halo",
    routines: [{ name: "Morning briefing", when: "Weekdays · 08:30" }],
    tasks: [{ title: "Briefing for Thursday", state: "Done · posted to atoms/briefing", tone: "done" }],
    memory: ["AGENTS.md", "who-reads-it.md"], reply: "I'll add that to tomorrow's briefing." },
  { id: "scout", name: "Scout", role: "Researches before you build", look: "pair",
    routines: [], tasks: [{ title: "Compare three queue libraries", state: "Done · handed to Atlas", tone: "done" }],
    memory: ["AGENTS.md", "queues.md"], reply: "Starting the research now. I'll hand the brief to Atlas when it's done." },
  { id: "ops", name: "Ops", role: "Runs project checks", look: "twin", presence: "working",
    routines: [{ name: "Check the Cloudflare failover", when: "Daily · 07:00" }],
    tasks: [{ title: "Verify the Cloudflare failover", state: "Running · claimed on Board", tone: "run" }],
    memory: ["AGENTS.md", "runbook.md"], reply: "I'll run the check and reply in the thread." },
];

const DOT = { wait: "bg-accent-command", done: "bg-accent-add", run: "bg-[#4f8fe8]" } as const;

/// Atoms: always-on agents with a role, a memory and routines.
export function AtomsFeature({ onNavigate }: { onNavigate: Navigate }) {
  const [selected, setSelected] = useState("atlas");
  const [tab, setTab] = useState<"Activity" | "Library">("Activity");
  const [draft, setDraft] = useState("");
  const [chats, setChats] = useState<Record<string, { from: "you" | "atom"; text: string }[]>>({});
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  const atom = ATOMS.find((item) => item.id === selected)!;
  const chat = chats[selected] ?? [];
  const waiting = atom.tasks.filter((task) => task.tone === "wait");
  const [thinking, setThinking] = useState<string[]>([]);
  const presenceOf = (item: { id: string }): AtomPresence =>
    thinking.includes(item.id) ? "thinking" : ATOMS.find((a) => a.id === item.id)?.presence ?? "idle";

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    const id = selected;
    setChats((all) => ({ ...all, [id]: [...(all[id] ?? []), { from: "you", text }] }));
    setDraft("");
    setThinking((all) => [...all, id]);
    timers.current.push(window.setTimeout(() => {
      setThinking((all) => all.filter((item) => item !== id));
      setChats((all) => ({ ...all, [id]: [...(all[id] ?? []), { from: "atom", text: ATOMS.find((a) => a.id === id)!.reply }] }));
    }, 1800));
  };

  return (
    <FeatureWindow place="atoms" onNavigate={onNavigate}
      tabs={<><ItemTab icon={<AtomAvatar look={atom.look} size={16} />} label={atom.name} active /><AddTab /></>}
      sidebar={
        <AtomsSidebar atoms={ATOMS} currentAtom={selected} presenceOf={presenceOf} onAtom={setSelected}
          counts={{ Inbox: 3, Tasks: 1 }} channels={BOARD_CHANNELS} onBoard={() => onNavigate("board")} />
      }
      main={
        <section className="flex min-h-0 flex-1 flex-col items-center overflow-hidden px-10 pt-4 pb-5">
          <span className="flex h-8 items-center gap-2 rounded-full border border-border px-3 text-ui"><AtomAvatar look={atom.look} size={16} />{atom.name}</span>
          <div className="flex min-h-0 w-full max-w-2xl flex-1 flex-col justify-center gap-3">
            {!chat.length && (
              <div className="flex flex-col items-center gap-3 text-center">
                <AtomAvatar look={atom.look} presence={presenceOf(atom)} size={120} />
                <p className="text-ui text-muted-foreground">{atom.role}</p>
              </div>
            )}
            {chat.map((line, i) => line.from === "you" ? (
              <p key={i} className="max-w-[85%] self-end rounded-xl bg-card px-3 py-2 text-chat">{line.text}</p>
            ) : (
              <p key={i} className="flex items-start gap-2 text-chat"><AtomAvatar look={atom.look} size={20} className="mt-0.5 shrink-0" />{line.text}</p>
            ))}
          </div>
          <div className="w-full max-w-2xl">
            {waiting.length > 0 && (
              <div className="mb-2 rounded-xl border border-border bg-card/60 px-3 py-2 text-ui">
                <p className="mb-1 font-medium">Waiting on you</p>
                {waiting.map((task) => <p key={task.title} className="flex items-center gap-2 py-0.5"><span className="size-1.5 rounded-full bg-accent-command" />{task.title}<span className="ml-auto text-muted-foreground">Open</span></p>)}
              </div>
            )}
            <form onSubmit={(event) => { event.preventDefault(); send(); }} className="flex items-center gap-2 rounded-2xl border border-edge-surface bg-composer px-4 py-3">
              <input value={draft} onChange={(event) => setDraft(event.target.value)} aria-label={`Message ${atom.name}`} placeholder={`Message ${atom.name}…`}
                className="min-w-0 flex-1 bg-transparent text-prompt outline-none placeholder:text-muted-foreground" />
              <button type="submit" aria-label="Send" className="grid size-7 place-items-center rounded-full bg-primary text-primary-foreground"><ArrowUp className="size-4" /></button>
            </form>
          </div>
        </section>
      }
      panelWidth={360}
      panelBar={<><ItemTab icon={<AtomAvatar look={atom.look} size={14} />} label="Atom" active fixed /><span className="flex-1" /><X className="mr-2 size-4 text-muted-foreground" /></>}
      panel={
        <aside aria-label="Atom details" className="flex w-[360px] flex-col overflow-hidden px-4 pt-3 text-ui">
          <Settings className="size-4 text-muted-foreground" />
          <div className="mb-3 flex flex-col items-center gap-1.5">
            <AtomAvatar look={atom.look} presence={presenceOf(atom)} size={56} />
            <span className="text-sm font-medium">{atom.name}</span>
          </div>
          <div className="mb-4 flex justify-center gap-1">
            {(["Activity", "Library"] as const).map((name) => (
              <button key={name} type="button" aria-pressed={tab === name} onClick={() => setTab(name)}
                className={cx("h-7 rounded-md px-2.5", tab === name ? "bg-sidebar-accent text-foreground" : "text-muted-foreground hover:text-foreground")}>{name}</button>
            ))}
          </div>
          {tab === "Activity" ? (
            <>
              <p className="mb-1.5 text-muted-foreground">Routines</p>
              <div className="mb-4 flex flex-col gap-1">
                {atom.routines.map((routine) => (
                  <div key={routine.name} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2"><Clock className="size-3.5 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{routine.name}</span><span className="shrink-0 text-muted-foreground">{routine.when}</span></div>
                ))}
                {!atom.routines.length && <div className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-muted-foreground"><Clock className="size-3.5" />Create a routine</div>}
              </div>
              <p className="mb-1.5 text-muted-foreground">Tasks</p>
              <div className="flex flex-col rounded-lg border border-border">
                {atom.tasks.map((task) => (
                  <div key={task.title} className="flex gap-2 border-b border-border px-3 py-2 last:border-b-0">
                    <span className={cx("mt-1.5 size-1.5 shrink-0 rounded-full", DOT[task.tone])} />
                    <span className="min-w-0"><span className="block truncate">{task.title}</span><span className="block truncate text-muted-foreground">{task.state}</span></span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <p className="mb-1.5 text-muted-foreground">Memory</p>
              <div className="flex flex-col rounded-lg border border-border">
                {atom.memory.map((file) => <div key={file} className="flex items-center gap-2 border-b border-border px-3 py-2 last:border-b-0"><FileText className="size-3.5 text-muted-foreground" />{file}</div>)}
              </div>
              <p className="mt-3 text-muted-foreground">An Atom keeps its own folder: its role, what it remembers and its routines.</p>
            </>
          )}
        </aside>
      }
    />
  );
}
