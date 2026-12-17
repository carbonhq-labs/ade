import { emit } from "@tauri-apps/api/event";
import { atomPreview, type Atom } from "@/components/atoms/types";
import { pushNotice } from "@/hooks/useNotices";
import { parseAtomReply } from "@/lib/atomReply";
import { channel } from "@/lib/channel";
import { setSessions } from "@/lib/sessionStore";
import type { AgentEvent, Project, SessionIndexItem as Thread } from "@/types/events";
import type { DemoNotice } from "./remoteToasts";
import { chatEvent, completed, prompt } from "./threadChats";
import { playback, type Reply } from "./threadPlayback";
import { cloudMachine, createPersonalServers, devices, type MachineId } from "./workspaceMachines";

type Destination = MachineId | "worktree" | "checkout";

type World = {
  index: Thread[];
  numbers?: Map<string, number>;
  reports?: Thread[];
  projects: (Project & { code?: string })[];
  atoms: Atom[];
  logs: Map<string, AgentEvent[]>;
  dirtyFiles?: (thread: Thread) => number;
  create: (title: string, project: Project, atom: Atom) => Thread;
  stop: (sessionId: string) => void;
};

function tasks(text: string) {
  const match = text.match(/^(?:start|open|launch|create|spin up|run)\s+(?:(a|one|two|three|four|five|six|seven|eight|\d+)\s+)?(?:(?:new|fake|demo)\s+)?(?:threads?|tasks?)\b[\s:,-]*(?:(?:to|for)\s+)?(.*)/is);
  if (!match) return [];
  const [, count, request] = match;
  const numbers: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
  const n = Math.min(8, numbers[count?.toLowerCase()] || Number(count) || 1);
  const parts = request.split(n > 1 ? /\s+(?:and|then)\s+|[,;\n]+/i : /[;\n]+/)
    .map(s => s.trim().replace(/^(?:[-*]|\d+[.)]|one (?:to|for))\s*/i, "")).filter(Boolean);
  if (!parts.length || /^show me how you work/i.test(request)) {
    return Array.from({ length: n }, (_, i) => ["Review the latest changes", "Run the test suite"][i] ?? "Demo thread " + (i + 1));
  }
  if (n <= 1) return parts.slice(0, 8);
  if (parts.length > n) parts.splice(n - 1, Infinity, parts.slice(n - 1).join(" and "));
  return Array.from({ length: n }, (_, i) => parts[i] ?? (parts[0] + " · " + (i + 1)));
}

export const plainMessage = (text: string) => text.replace(/\[([^\]]+)\]\((?:thread|report):[^)]+\)/g, "$1");

export function threadLink(t: Thread) {
  return "[" + t.title.replaceAll("]", "］") + "](thread:" + t.sessionId + ")";
}

export function threadCode(code: string | undefined, number: number | undefined) {
  if (number === undefined) return null;
  return code ? `${code}-${number}` : `#${number}`;
}

export function createTeam({ index, reports = [], numbers = new Map<string, number>(), projects, atoms, logs, dirtyFiles, create, stop }: World) {
  const next = new Map<string, number>();
  const projectFor = (t: Thread) => projects.find(p => p.path === t.projectPath) ??
    (atoms.some(a => a.sessionId === t.sessionId) ? projects[0] : undefined);
  function register(t: Thread) {
    const path = projectFor(t)?.path ?? t.projectPath;
    const number = numbers.get(t.sessionId) ?? next.get(path) ?? 1;
    numbers.set(t.sessionId, number);
    next.set(path, Math.max(number + 1, next.get(path) ?? 1));
  }
  for (const thread of index) {
    if (!thread.archived && !atoms.some(a => a.sessionId === thread.sessionId)) register(thread);
  }
  const code = (t: Thread) => threadCode(projectFor(t)?.code, numbers.get(t.sessionId));
  function agentHistory(id: string) {
    const agents = [];
    let number = 0;
    for (const { payload, ts } of logs.get(id) ?? []) {
      if (payload.type !== "subagent_started") continue;
      const match = /^Subagent (\d+)$/.exec(payload.label);
      number = match ? Number(match[1]) : number + 1;
      agents.push({ id: payload.agentId, number, title: payload.description || payload.prompt || payload.label, ts });
    }
    return agents.reverse();
  }
  const changes = channel<void>();
  let revision = 0;
  function refresh() { revision++; changes.emit(); }
  const servers = createPersonalServers(list => {
    void emit("servers_changed", list);
    refresh();
  });
  const machines = new Map<string, MachineId>();
  function machine(id: string) {
    const selected = machines.get(id);
    return selected === "cloud" ? cloudMachine : devices.find(d => d.id === selected) ?? devices[0];
  }
  const moving = new Map<string, { target: Destination; timer: ReturnType<typeof setTimeout> }>();
  const movesByTurn = new Map<string, { machine: MachineId; text: string }[]>();
  const queued = new Map<string, { from: Thread; text: string }[]>();
  const subagents = new Set<string>();
  const byId = (id: string) => index.find(t => t.sessionId === id) ?? reports.find(t => t.sessionId === id);
  const atomFor = (id: string | null) => atoms.find(a => a.sessionId === id);
  const replaying = new Set<Thread>();
  const pendingReports = new Map<string, Thread[]>();
  const threads = (id: string) => [...index, ...reports].filter(t => (!t.archived || replaying.has(t)) && t.parentSessionId === id);
  const busy = (t: Thread) => replaying.has(t) || t.status === "in_progress" || moving.has(t.sessionId);
  function notify(thread: Thread, label: string, symbol: DemoNotice["symbol"]) {
    const notice: DemoNotice = { sessionId: thread.sessionId, kind: "completed", label, symbol, subject: thread.title };
    pushNotice(notice);
  }
  function report(ownerId: string) {
    const owner = byId(ownerId);
    const batch = pendingReports.get(ownerId);
    if (!batch || !owner || busy(owner)) return;
    const attached = batch.filter(t => t.parentSessionId === ownerId && index.includes(t) && !t.archived);
    if (attached.some(busy)) return;
    pendingReports.delete(ownerId);
    const done = attached.filter(t => status(t) === "Done");
    if (!done.length) return;
    const text = (done.length === 1 ? "One thread reported back." : done.length + " threads reported back.") +
      "\n\n" + done.map(t => "- " + threadLink(t) + " — " + (atomPreview(logs.get(t.sessionId)) ?? "Done")).join("\n");
    const events = logs.get(ownerId)!;
    const reply = chatEvent(owner, events.length + 1, { type: "assistant_text", text, block: null });
    const end = chatEvent(owner, events.length + 2, completed(text, 0));
    events.push(reply, end);
    owner.modified = end.ts;
    void emit("agent_event", reply);
    void emit("agent_event", end);
  }
  function drain(t: Thread) {
    if (busy(t) || !index.includes(t)) return;
    const next = queued.get(t.sessionId)?.shift();
    if (next) return message(next.from, t, next.text);
    report(t.parentSessionId ?? t.sessionId);
  }
  function cancelMove(t: Thread) {
    clearTimeout(moving.get(t.sessionId)?.timer);
    moving.delete(t.sessionId);
    refresh();
    drain(t);
  }
  function recordMove(t: Thread, target: Destination) {
    const turn = logs.get(t.sessionId)?.at(-1);
    if (turn?.payload.type !== "turn_completed") return;
    const { id, name } = machine(t.sessionId);
    let text = "Moved to Cloud";
    if (target === "worktree") text = "Moved to a new worktree on " + name;
    else if (target === "checkout") text = "Returned to the current checkout on " + name;
    else if (target !== "cloud") {
      const checkout = t.worktreeName ? " in worktree " + t.worktreeName : " in the current checkout";
      text = (target === "local" ? "Returned to " : "Moved to ") + name + checkout;
    }
    const count = id !== "cloud" && dirtyFiles?.(t);
    if (count) text += ` · ${t.projectPath} has ${count} ${count === 1 ? "file" : "files"} with uncommitted changes`;
    movesByTurn.set(turn.id, [...movesByTurn.get(turn.id) ?? [], { machine: id, text }]);
  }
  function handoff(t: Thread, target: Destination) {
    if (busy(t)) return;
    const id = t.sessionId;
    const server = servers.find(target);
    if (target === machine(id).id || (server && server.status !== "connected")) return;
    const timer = setTimeout(() => {
      moving.delete(id);
      if (!index.includes(t)) return;
      if (target === "worktree" || target === "checkout") {
        t.worktreeName = target === "checkout" ? null : code(t)?.toLowerCase() ?? "thread-" + id.slice(-8);
        notify(t, target === "worktree" ? "Moved to a new worktree" : "Moved to current checkout", "local");
      } else {
        machines.set(id, target);
        const label = target === "cloud" ? "Continued in Cloud" : "Continued on " + (target === "local" ? "this Mac" : machine(id).name);
        notify(t, label, target === "cloud" ? "upload" : "local");
      }
      recordMove(t, target);
      refresh();
      drain(t);
    }, target === "cloud" ? 6000 : 1700);
    moving.set(id, { target, timer });
    refresh();
  }
  function start(atom: Atom, project: Project, title: string) {
    const child = create(title, project, atom);
    register(child);
    child.parentSessionId = atom.sessionId;
    pendingReports.set(atom.sessionId, [...(pendingReports.get(atom.sessionId) ?? []), child]);
    child.status = "in_progress";
    index.unshift(child);
    const events = logs.get(child.sessionId)!;
    events.push(chatEvent(child, 1, prompt(title, null, { sessionId: atom.sessionId, title: atom.name, machine: null })));
    setSessions(prev => [...prev, { ...child, events: structuredClone(events), olderBefore: null }]);
    void emit("session_created", { ...child });
    run(child, title);
    return child;
  }
  function insert(t: Thread, text: string, from?: Thread) {
    const events = logs.get(t.sessionId)!;
    t.modified = new Date().toISOString();
    const sender = from ? { sessionId: from.sessionId, title: from.title, machine: machine(from.sessionId).id === "local" ? null : machine(from.sessionId).name } : null;
    const event = chatEvent(t, events.length + 1, prompt(text, null, sender));
    events.push(event);
    void emit("agent_event", event);
  }
  function message(from: Thread, to: Thread, text: string) {
    if (from === to || !text.trim() || to.archived) return;
    if (busy(to)) {
      queued.set(to.sessionId, [...(queued.get(to.sessionId) ?? []), { from, text }]);
      refresh();
      return;
    }
    insert(to, text, from);
    run(to, text, { text: "Received your message, **" + from.title + "**. I’ll keep it with this thread." });
  }
  function send(t: Thread, text: string) {
    insert(t, text);
    run(t, text);
  }
  function command(t: Thread, text: string): Reply | undefined {
    const atom = atomFor(t.sessionId);
    const children = threads(t.sessionId);
    const requests = atom && tasks(text);
    if (atom && requests?.length) {
      const created = requests.reverse().map(request => {
        const project = projects.find(p => request.toLowerCase().split(/[^a-z0-9-]+/).includes(p.name));
        return start(atom, project ?? projects[0], request);
      }).reverse();
      return { text: "Started " + created.length + (created.length === 1 ? " thread" : " threads") + ".\n\n" +
        created.map(child => "- " + threadLink(child)).join("\n") };
    }
    const target = (name: string) => {
      const key = name.trim().replace(/^["“]|["”?.]$/g, "").toLowerCase();
      if (key === "first thread" || key === "the first thread") return children[0];
      if (key === "second thread" || key === "the second thread") return children[1];
      if (/^(?:thread\s*)?#?\d+$/.test(key)) {
        return children.find(child => code(child) === key) ?? children[Number(key.replace(/\D/g, "")) - 1];
      }
      const matches = (other: Thread) => other !== t && !other.archived && (other.title.toLowerCase() === key || code(other)?.toLowerCase() === key);
      const own = children.filter(matches);
      const candidates = own.length ? own : index.filter(matches);
      return candidates.length === 1 ? candidates[0] : undefined;
    };
    const inspect = atom && text.match(/^(?:inspect|check|show|status of) (.+)$/i);
    if (inspect) {
      const child = target(inspect[1]);
      if (child && children.includes(child)) {
        const latest = atomPreview(logs.get(child.sessionId));
        return { text: threadLink(child) + " · " + status(child) + " · " +
          machine(child.sessionId).name + "\n\n" +
          (latest ?? "No update yet.") };
      }
    }
    const send = text.match(/^(?:message|tell|send (?:a )?message to)\s+(.+?)(?::\s*| to )(.+)/is);
    if (send) {
      const to = target(send[1]);
      if (!to) return { text: "Choose a thread by its full title or use the message picker." };
      const status = busy(to) ? "Queued a message for " : "Sent a message to ";
      message(t, to, send[2]);
      return { text: status + (atom && children.includes(to) ? threadLink(to) : to.title) + "." };
    }
    const halt = atom && text.match(/^(?:stop|cancel)\s+(.+?)\.?$/i);
    if (halt) {
      const all = /^all(?: threads)?$/i.test(halt[1]);
      const selected = target(halt[1]);
      const active = children.filter(c => (all || c === selected) && c.status === "in_progress");
      active.forEach(c => stop(c.sessionId));
      return { text: active.length ? "Stopped " + active.map(threadLink).join(", ") + "." : "No matching threads are running." };
    }
    const task = text.match(/\b(?:run|spawn|start|launch|ask|use) (?:a |one )?sub[ -]?agent\b[\s:]*(?:to )?(.*)/is);
    if (task) return { subagent: task[1] || "Review the branch", text: "The subagent finished **" +
      (task[1] || t.title) + "**. All 8 checks passed on `" + t.branch + "`." };
    if (atom) return { text: children.length ? "I’m managing these threads.\n\n" +
      children.map(c => "- " + threadLink(c) + " — " + status(c)).join("\n") :
      "I’m ready. Try “Start two threads to review the release and test the build”." };
  }
  function run(t: Thread, text: string, reply?: Reply) {
    const message = parseAtomReply(text)?.message ?? text;
    const response = reply ?? command(t, message.trim().replace(/^(?:(?:please|can you|could you|just) )+/i, ""));
    if (response?.subagent) subagents.add(t.sessionId);
    const play = playback(t, logs.get(t.sessionId)!, response);
    refresh();
    void play.then(() => {
      if (response?.subagent) subagents.delete(t.sessionId);
      refresh();
      drain(t);
    });
  }
  function status(t: Thread) {
    if (moving.has(t.sessionId)) return "Moving";
    if (subagents.has(t.sessionId)) return "Running subagent";
    if (busy(t)) return "Working";
    const last = logs.get(t.sessionId)?.at(-1)?.payload;
    if (last?.type !== "turn_completed") return "Idle";
    return last.stopReason === "interrupted" ? "Stopped" : "Done";
  }
  return { subscribe: changes.subscribe, version: () => revision, refresh, projects, atoms, index, reports, replaying, byId, atomFor, threads, busy, code, register, projectFor, agentHistory,
    start, stop, status, message, send, run, handoff, cancelMove, moving, movesByTurn, machine, machines, servers, notify, queued, drain };
}

export type Team = ReturnType<typeof createTeam>;
