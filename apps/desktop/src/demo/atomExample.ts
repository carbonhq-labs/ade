import { setSessions } from "@/lib/sessionStore";
import type { AgentEvent, AgentEventPayload, SessionIndexItem as Thread } from "@/types/events";
import { chatEvent, completed, prompt } from "./threadChats";
import { threadLink, type Team } from "./threadTeam";

export const pullName = "carbonhq-labs/ade#66";

export function atomExample(team: Team, owner: Thread, reports: Thread[], layout: Thread, logs: Map<string, AgentEvent[]>) {
  const id = owner.sessionId;
  const [map, survey] = reports.map(threadLink);
  const events = logs.get(id)!;
  const add = (minutes: number, payload: AgentEventPayload) => {
    const ts = new Date(Date.now() - minutes * 60_000).toISOString();
    events.push(chatEvent(owner, events.length + 1, payload, ts));
    return events.at(-1)!;
  };
  const say = (minutes: number, text: string) => add(minutes, { type: "assistant_text", text, block: null });
  const end = (minutes: number) => {
    const last = events.at(-1)!.payload;
    if (last.type === "assistant_text") add(minutes, completed(last.text, 3000));
  };
  const greeting = events.length;
  add(115, prompt("You're my everything buddy"));
  const role = say(114, "Sounds good. I’m your general-purpose Atom now.\n\nI’ll give each job its own thread and bring you the results, PRs that are ready, and decisions that need you. For Carbon, I’ll open a GitHub issue before editing code and wait for your OK before merging.\n\nWhat should I start on?");
  end(114);
  add(110, prompt("can you just start two fake tasks to show me how you work"));
  const started = say(109, "I started two demo threads. Both can read the repo. Neither will edit code, open PRs or create issues.\n\n- " + map + " maps each app, its entry points and what a new contributor should read first.\n- " + survey + " counts TODO and FIXME comments and picks the five most worth fixing.\n\nEach thread runs on its own machine and sends me a short report. You can open either one to watch it work. I’ll send you a combined summary and archive both threads when they’re done.");
  say(108, "Both demo threads have reported back. I’ve archived them.\n\n- **Repo map** (" + map + ") The desktop app accounts for most of the code. Start with `AGENTS.md`, `DESIGN.md` and `SERVE-PLAN.md`. The full map is in [reports/ADEB-4.md](report:" + reports[0].sessionId + ").\n- **TODO survey** (" + survey + ") No TODO or FIXME comments turned up. The team tracks open work in GitHub issues. See [reports/ADEB-5.md](report:" + reports[1].sessionId + ").\n\nThe map turned up one real problem. `apps/` holds seven apps, but the “Repo layout” section of `AGENTS.md` lists only four. `cli`, `cloud` and `island` are missing. Do you want a thread to update that section?");
  end(108);
  add(25, prompt("just start a thread to show me"));
  const fixing = say(24, "I started " + threadLink(layout) + ". It’ll add `cli`, `cloud` and `island` to the repo layout in `AGENTS.md` and fix the “three apps” intro line. If `CLAUDE.md` is a copy, it’ll update that too.\n\nThe thread will open a ready PR. I’ll check it before bringing it to you to merge. If it spots other stale sections, it’ll list them here.");
  const approval = say(20, pullName + " is ready to merge. It only changes the repo layout docs, and it’s waiting on your go-ahead.\n\nThe thread also found two stale lines about the root `package.json` and the release pipeline, and a missing `crates/` entry. I can send the same thread back to fix those in this PR if you’d like.");
  end(20);
  owner.modified = approval.ts;

  const frames = [
    { count: greeting, delay: 1600 },
    { count: role.seq - 1, delay: 1100 },
    { count: role.seq + 1, delay: 2900 },
    { count: started.seq - 1, delay: 1400 },
    { count: started.seq, delay: 9000, running: reports },
    { count: fixing.seq - 2, delay: 5000 },
    { count: fixing.seq - 1, delay: 1100 },
    { count: fixing.seq, delay: 6500, running: [layout] },
  ];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let frame: typeof frames[number] | undefined;
  function show(step: number) {
    clearTimeout(timer);
    const prior = [...team.replaying];
    frame = frames[step];
    team.replaying.clear();
    for (const t of frame?.running ?? []) {
      if (!team.busy(t) && t.parentSessionId === id) team.replaying.add(t);
    }
    const affected = [...prior, ...team.replaying];
    const visible = frame ? events.slice(0, frame.count) : events.slice();
    setSessions(prev => prev.map(s => {
      if (s.sessionId === id) return { ...s, events: visible };
      const child = affected.find(t => t.sessionId === s.sessionId);
      if (!child) return s;
      const log = logs.get(child.sessionId)!;
      if (!team.replaying.has(child)) return { ...s, events: log.slice() };
      const offset = Date.now() - Date.parse(log[1].ts);
      return { ...s, events: log.slice(0, 2).map(e => ({ ...e, ts: new Date(Date.parse(e.ts) + offset).toISOString() })) };
    }));
    for (const child of prior) team.drain(child);
    team.refresh();
    if (frame) timer = setTimeout(() => show(step + 1), frame.delay);
  }
  return {
    id, layout, approval,
    get playing() { return !!frame; },
    get editing() { return frame?.count === started.seq - 1; },
    replay: () => show(0),
    finish: () => { if (frame) show(-1); },
    dispose: () => clearTimeout(timer),
  };
}

export type Example = ReturnType<typeof atomExample>;
