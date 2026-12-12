"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, MessagesSquare, Pencil, Play, Plus, X } from "lucide-react";

import { ItemTab, AddTab } from "@/components/app/Tabs";
import { TimerGlyph } from "@/components/app/glyphs";
import { cx } from "@/components/app/Window";
import { FeatureWindow, type Navigate } from "./FeatureWindow";

type Status = "Succeeded" | "Running" | "Needs approval" | "Failed";
type Run = { when: string; status: Status; detail: string };
type Automation = {
  id: string; name: string; board?: string; prompt: string; meta: string; cadence: string;
  next: string; enabled: boolean; runs: Run[];
};

const START: Automation[] = [
  { id: "briefing", name: "Morning briefing", prompt: "Read yesterday's merged PRs, open issues and Board threads, and post a short briefing to atoms/briefing.",
    meta: "carbon · Claude Code · Sonnet 5.5 · Auto", cadence: "Weekdays · 08:30 · Europe/Paris", next: "Next · Tomorrow, 08:30",
    enabled: true, runs: [{ when: "Today, 08:30", status: "Succeeded", detail: "Posted the briefing: 6 PRs merged, 2 issues need a label." }, { when: "Yesterday, 08:30", status: "Succeeded", detail: "Posted the briefing." }] },
  { id: "cleanup", name: "Clear build output", prompt: "Run `python3 scripts/clean-build-output.py` from the project root and report the total.",
    meta: "carbon · Claude Code · Haiku 5.5 · Bypass permissions", cadence: "Every 6h from 00:00 · Europe/Paris", next: "Next · Today, 18:00",
    enabled: true, runs: [{ when: "Today, 12:00", status: "Succeeded", detail: "Freed 4.2 GB across 3 worktrees." }] },
  { id: "triage", name: "Triage new issues", board: "carbon/triage", prompt: "When a message lands, label the issues it names and reply in the thread with what you did.",
    meta: "carbon · Codex · Sol · Auto", cadence: "On each message in carbon/triage · replies in the thread", next: "Listening on carbon/triage",
    enabled: true, runs: [{ when: "Today, 14:12", status: "Needs approval", detail: "Wants to close FOR-149 as a duplicate." }] },
  { id: "links", name: "Check docs links", prompt: "Crawl carbonhq.sh/docs and list every broken link with the page it sits on.",
    meta: "site · Claude Code · Haiku 5.5 · Plan", cadence: "Weekly · Mon · 09:00 · Europe/Paris", next: "Paused",
    enabled: false, runs: [{ when: "Dec 1, 09:00", status: "Failed", detail: "The docs preview was down; nothing to crawl." }] },
];

const TONE: Record<Status, string> = { Succeeded: "", Running: "text-muted-foreground", "Needs approval": "text-amber-400", Failed: "text-destructive" };

const BUTTON = "flex h-7 items-center gap-1.5 rounded-[min(var(--radius-md),12px)] px-2.5 text-ui font-medium transition-colors disabled:opacity-50 [&_svg]:size-3.5";

/// Automations: prompts on a schedule or on Board messages, each run a fresh session.
export function AutomationsFeature({ onNavigate }: { onNavigate: Navigate }) {
  const [list, setList] = useState(START);
  const [open, setOpen] = useState<string | null>("cleanup");
  const [editing, setEditing] = useState<Automation | "new" | null>(null);
  const timers = useRef<number[]>([]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const update = (id: string, change: (a: Automation) => Automation) => setList((all) => all.map((a) => a.id === id ? change(a) : a));
  const runNow = (id: string) => {
    update(id, (a) => ({ ...a, runs: [{ when: "Just now", status: "Running", detail: "A fresh session is working in the project checkout." }, ...a.runs] }));
    timers.current.push(window.setTimeout(() => update(id, (a) => ({
      ...a, runs: [{ when: "Just now", status: "Succeeded", detail: id === "cleanup" ? "Freed 1.1 GB across 2 worktrees." : "Done. The session is in the sidebar." }, ...a.runs.slice(1)],
    })), 2200));
  };
  const save = (name: string) => {
    if (editing === "new") {
      const id = `new-${list.length}`;
      setList((all) => [...all, { id, name: name || "Untitled automation", prompt: "Summarise what changed in the repo today.", meta: "carbon · Claude Code · Sonnet 5.5 · Auto",
        cadence: "Daily · 18:00 · Europe/Paris", next: "Next · Today, 18:00", enabled: true, runs: [] }]);
      setOpen(id);
    } else if (editing) update(editing.id, (a) => ({ ...a, name: name || a.name }));
    setEditing(null);
  };

  return (
    <FeatureWindow place="automations" onNavigate={onNavigate}
      tabs={<><ItemTab icon={<TimerGlyph className="size-3.5 shrink-0 text-muted-foreground" />} label="Automations" active /><AddTab /></>}
      main={
        <section className="relative min-h-0 flex-1 overflow-hidden">
          <div className="mx-auto max-w-4xl px-10 py-10">
            <header className="mb-6 flex items-center justify-between">
              <h2 className="text-xl font-semibold tracking-tight">Automations</h2>
              <button type="button" onClick={() => setEditing("new")} className={cx(BUTTON, "bg-primary text-primary-foreground shadow-sm hover:opacity-90")}><Plus />New automation</button>
            </header>
            <p className="mb-5 text-ui text-muted-foreground">You can close the window while the Carbon server is running. A sleeping or offline machine cannot run a schedule on time.</p>
            <div className="grid gap-3">
              {list.map((a) => {
                const expanded = open === a.id;
                const last = a.runs[0];
                const Chevron = expanded ? ChevronDown : ChevronRight;
                const running = last?.status === "Running";
                return (
                  <section key={a.id} className="overflow-hidden rounded-xl border border-border bg-card">
                    <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : a.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/40">
                      {a.board ? <MessagesSquare className="size-4 shrink-0 text-muted-foreground" /> : <TimerGlyph className="size-4 shrink-0 text-muted-foreground" />}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{a.name}</span>
                        <span className="block text-ui text-muted-foreground">{a.enabled ? a.next : "Paused"}</span>
                        {!expanded && last && <span className="block truncate text-ui text-muted-foreground">{last.detail}</span>}
                      </span>
                      <span className={cx("text-ui", last ? TONE[last.status] : "text-muted-foreground")}>{last?.status ?? "No runs yet"}</span>
                      <Chevron className="size-4 text-muted-foreground" />
                    </button>
                    {expanded && (
                      <div className="grid gap-4 border-t border-border px-4 py-4">
                        <div>
                          <p className="mb-1 text-ui text-muted-foreground">{a.meta}</p>
                          <p className="text-sm">{a.prompt}</p>
                          <p className="mt-2 text-ui text-muted-foreground">{a.cadence}</p>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {!a.board && <button type="button" disabled={running} onClick={() => runNow(a.id)} className={cx(BUTTON, "bg-secondary text-foreground hover:bg-accent")}><Play />Run now</button>}
                          <button type="button" onClick={() => setEditing(a)} className={cx(BUTTON, "border border-border hover:bg-accent")}><Pencil />Edit</button>
                          <button type="button" onClick={() => update(a.id, (x) => ({ ...x, enabled: !x.enabled }))} className={cx(BUTTON, "border border-border hover:bg-accent")}>{a.enabled ? "Pause" : "Resume"}</button>
                        </div>
                        <div className="border-t border-border pt-3">
                          <h3 className="mb-1 text-ui font-medium">Run history</h3>
                          {!a.runs.length && <p className="text-ui text-muted-foreground">Runs will appear here.</p>}
                          {a.runs.slice(0, 3).map((run, i) => (
                            <div key={i} className="flex items-baseline gap-3 py-1 text-ui">
                              <span className="w-28 shrink-0 text-muted-foreground">{run.when}</span>
                              <span className={cx("w-28 shrink-0", TONE[run.status])}>{run.status}</span>
                              <span className="min-w-0 truncate text-muted-foreground">{run.detail}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
          </div>
          {editing && <Editor automation={editing === "new" ? undefined : editing} onCancel={() => setEditing(null)} onSave={save} />}
        </section>
      }
    />
  );
}

const FIELD = "h-8 w-full rounded-md border border-border bg-background/60 px-2.5 text-ui";

/// The editor, as the app's dialog lays it out. Only the name is kept on save.
function Editor({ automation, onCancel, onSave }: { automation?: Automation; onCancel: () => void; onSave: (name: string) => void }) {
  const [name, setName] = useState(automation?.name ?? "");
  const [trigger, setTrigger] = useState<"schedule" | "board">(automation?.board ? "board" : "schedule");
  return (
    <div className="absolute inset-0 z-20 grid place-items-center bg-black/40">
      <form role="dialog" aria-label={automation ? "Edit automation" : "New automation"} onSubmit={(event) => { event.preventDefault(); onSave(name.trim()); }}
        className="flex w-[480px] flex-col gap-3 rounded-xl border border-border bg-popover p-5 text-ui shadow-2xl">
        <div className="flex items-center justify-between"><h3 className="font-medium">{automation ? "Edit automation" : "New automation"}</h3>
          <button type="button" aria-label="Close" onClick={onCancel} className="text-muted-foreground hover:text-foreground"><X className="size-4" /></button></div>
        <label className="grid gap-1.5">Name<input value={name} onChange={(event) => setName(event.target.value)} placeholder="Nightly link check" className={FIELD} /></label>
        <label className="grid gap-1.5">Prompt<textarea readOnly value={automation?.prompt ?? "Summarise what changed in the repo today."} rows={3} className="w-full resize-none rounded-md border border-border bg-background/60 px-2.5 py-2 text-ui" /></label>
        <div className="grid grid-cols-2 gap-3">
          <span className="grid gap-1.5">Project<span className={cx(FIELD, "flex items-center justify-between")}>carbon<ChevronDown className="size-3.5 text-muted-foreground" /></span></span>
          <span className="grid gap-1.5">Agent<span className={cx(FIELD, "flex items-center justify-between")}>Claude Code<ChevronDown className="size-3.5 text-muted-foreground" /></span></span>
        </div>
        <span className="grid gap-1.5">Starts on
          <span className="grid grid-cols-2 gap-2">
            {(["schedule", "board"] as const).map((id) => (
              <button key={id} type="button" aria-pressed={trigger === id} onClick={() => setTrigger(id)}
                className={cx("flex h-9 items-center gap-2 rounded-lg border px-3", trigger === id ? "border-foreground/60" : "border-border text-muted-foreground")}>
                {id === "schedule" ? <TimerGlyph className="size-3.5" /> : <MessagesSquare className="size-3.5" />}{id === "schedule" ? "A schedule" : "Board messages"}
              </button>
            ))}
          </span>
        </span>
        <p className="text-muted-foreground">{trigger === "schedule" ? "Repeating · every 6 hours from 00:00 · Europe/Paris" : "Each new message in carbon/triage starts a run."}</p>
        <div className="mt-1 flex justify-end gap-2">
          <button type="button" onClick={onCancel} className={cx(BUTTON, "hover:bg-accent")}>Cancel</button>
          <button type="submit" className={cx(BUTTON, "bg-primary text-primary-foreground")}>{automation ? "Save changes" : "Create"}</button>
        </div>
      </form>
    </div>
  );
}
