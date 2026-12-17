import { emit } from "@tauri-apps/api/event";
import { mockConvertFileSrc, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { useContext, useEffect, useLayoutEffect } from "react";
import { PreviewNavigation, WorkspacePreview, type PreviewHeroProps, type PreviewNotice, type PreviewSearchProps } from "@/components/WorkspacePreview";
import { pushNotice } from "@/hooks/useNotices";
import { pullPreview } from "./pullPreview";
import { atomExample } from "./atomExample";
import { devices, type DeviceId } from "./workspaceMachines";
import { createTeam } from "./threadTeam";
import { AGENT_NAMES } from "@/lib/model";
import { handoff } from "./handoff";
import { cancelRun, playback } from "./threadPlayback";
import { atomPreview } from "@/components/atoms/types";
import { editIssueTabs } from "@/lib/issueTabs";
import { boardCommand, issue } from "./threadBoard";
import ReactDOM from "react-dom/client";
import "streamdown/styles.css";
import { setSessions } from "@/lib/sessionStore";
import { canvas, welcomeFrame, chatEvent, chatHistory, chats, layoutChat, reportChats, completed, prompt, type Chat } from "./threadChats";
import { welcomeImage, welcomeDocument } from "./threadWelcome";
import { browserCommand } from "./threadBrowser";
import { terminalCommand } from "./threadTerminal";
import { branchPulls, documentCommand, repoCommand, workspace, workspacePulls } from "./threadWorkspace";
import { models } from "./composerModels";
import type { AgentEvent, Harness, PrMark, Project, SessionIndexItem, SubscriptionUsage } from "@/types/events";
import type { Run, Schedule } from "@/components/automations/types";
import { recipe, sample, trigger, type Entry, type Recipe } from "./automations/recipes";
import ComposerUsage from "./ComposerUsage";
import WorkspaceAutomations from "./automations/Page";
import type { Draft } from "@/hooks/useDrafts";
import type { Atom, MemoryFile } from "@/components/atoms/types";

const DAY = 86_400_000;
const now = Date.now();
const projects: (Project & { code: string })[] = ["ade", "carbon-web", "forge"].map((name, i) => ({
  name, code: ["ADEB", "WEB", "FRG"][i], path: `/demo/${name}`, space: null, folders: [], remote: null, pinned: false,
  icon: null, color: [null, "purple", "orange"][i], lastSelected: new Date(now - i * DAY).toISOString(),
}));
const minutesAgo = [0, 3, 7, 12, 35, 68, 156, 240, 410];
const workspaces = new Map<string, ReturnType<typeof workspace>>();
let savedCanvas: string | undefined;
const logs = new Map<string, AgentEvent[]>();
function thread(title: string, project: Project, harness: Harness, i: number, sessionId: string = crypto.randomUUID(),
  sample?: { chat: Chat; age: number }): SessionIndexItem {
  const chat = sample?.chat ?? (i >= 0 ? chats[i % chats.length] : undefined);
  const archived = i >= chats.length;
  const modified = chat ? now - (sample?.age ?? minutesAgo[i] ?? i * 250) * 60_000 : Date.now();
  const date = new Date(modified).toISOString();
  const replay = i === 0 && !params.has("decision") && !params.has("pr");
  const history = replay && chat ? { ...chat, turns: chat.turns.slice(0, -1) } : chat;
  const events = history ? chatHistory({ sessionId, harness }, history, modified - (replay ? 30000 : 0), archived) : [];
  logs.set(sessionId, events);
  const cwd = chat ? project.path + "/.claude/worktrees/" + chat.branch : project.path;
  if (!workspaces.has(cwd)) workspaces.set(cwd, workspace(chat ?? {
    title, branch: "main", turns: [{ prompt: title, steps: [], reply: "" }],
  }));
  return {
    sessionId, title, harness, projectPath: project.path, cwd,
    branch: archived ? `archive/${i}` : chat?.branch ?? "main",
    model: models[harness][0].id, permissionMode: "auto", effort: "high", fast: false,
    created: events[0]?.ts ?? date, modified: date, titleLocked: false, aside: false, hidden: false, archived,
    canvases: i === 0 || chat?.branch === "welcome-first-project" ? [canvas] : [],
    worktreeName: null, worktreeRemoved: false, parentSessionId: null, pinned: false, threadId: null,
    status: i === 1 ? "completed" : !archived && chat?.working ? "in_progress" : "idle", forkFrom: null, issues: i === 0 ? [issue] : [], continueOff: false,
  };
}
editIssueTabs(state => {
  const tabs = state.tabs.map(tab =>
    tab.kind === "issue" && tab.ref.url === issue.url && tab.ref.title !== issue.title
      ? { ...tab, ref: { ...tab.ref, title: issue.title } } : tab);
  return tabs.every((tab, i) => tab === state.tabs[i]) ? state : { ...state, tabs };
});
const params = new URLSearchParams(location.search);
const count = params.get("sessions") === "none" ? 0 : params.get("sessions") === "thin" ? 5 : 140;
const index = Array.from({ length: count }, (_, i) =>
  thread(chats[i % chats.length].title, projects[i % projects.length], i % 2 ? "claude_code" : "codex", i,
    `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`));
const marks: PrMark[] = [[handoff.number, 0], [56, 0], [52, 0], [49, 2], [48, 4]].map(([number, threadIndex], i) => ({
  number, headRefName: chats[threadIndex].branch, isDraft: false,
  state: i === 0 || i === 3 ? "OPEN" : "MERGED", checksState: i === 0 ? "RUNNING" : "CLEAR",
  mergeable: null, mergeStateStatus: null,
}));
const first = index[0];
const atoms: Atom[] = [];
function addAtom(id: string, name: string, harness: Harness, look: string) {
  const folder = "/demo/atoms/" + id + "/" + name.replaceAll("/", "-");
  const chat = thread(name, { ...projects[0], path: folder }, harness, -1);
  const hello = "Hi Matthieu, I’m " + name + ", your new Atom. What would you like me to own for Carbon, and what should I start on first?";
  if (id === "buildie") chat.modified = chat.created = new Date(now - 7200000).toISOString();
  logs.set(chat.sessionId, [
    chatEvent(chat, 1, { type: "assistant_text", text: hello, block: null }, chat.modified),
    chatEvent(chat, 2, completed(hello, 0), chat.modified),
  ]);
  index.push(chat);
  atoms.push({ id, folder, harness, name, sessionId: chat.sessionId, role: "", created: chat.created,
    look, template: null, favorite: false, routines: [] });
  return chat;
}
const layout = count > chats.length
  ? thread(layoutChat.title, projects[0], "claude_code", -1, undefined, { chat: layoutChat, age: 20 })
  : null;
const reports = layout ? reportChats.map(chat => thread(chat.title, projects[0], "claude_code", -1, undefined, { chat, age: 108 })) : [];
const numbers = new Map<string, number>();
const layoutPull: PrMark = { number: 66, headRefName: layoutChat.branch, isDraft: false, state: "OPEN",
  checksState: "CLEAR", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" };
if (layout) {
  index.push(layout);
  marks.push(layoutPull);
  reports.forEach(t => { t.archived = true; });
}
const buildie = count ? addAtom("buildie", "Buildie", "codex", "carbon-blue") : null;
if (buildie) {
  const atom = atoms[0];
  atom.role = "Matthieu’s general-purpose Atom for Carbon. Coordinates threads across projects and reviews pull requests.";
  for (const child of index.slice(1, 3)) child.parentSessionId = atom.sessionId;
  if (layout) [...reports, layout].forEach((child, i) => {
    child.parentSessionId = atom.sessionId;
    numbers.set(child.sessionId, i + 4);
    const first = logs.get(child.sessionId)![0].payload;
    if (first.type === "user_message") first.from = { sessionId: atom.sessionId, title: atom.name, machine: null };
  });
}
const team = createTeam({
  index, projects, atoms, logs, numbers, reports,
  dirtyFiles: t => new Set(currentWorkspace(t)?.changes.map(change => change.path)).size,
  create(title, project, atom) {
    const child = thread(title, project, atom.harness, -1);
    child.branch = "atom/" + child.sessionId.slice(0, 8);
    child.worktreeName = child.branch;
    child.cwd = project.path + "/.claude/worktrees/" + child.branch;
    workspaces.set(child.cwd, workspace({ title, branch: child.branch, turns: [{ prompt: title, steps: [], reply: "" }] }));
    return child;
  },
  stop: sessionId => answer("interrupt_session", { sessionId }),
});
if (first) team.machines.set(first.sessionId, "cloud");
if (buildie) {
  team.register(buildie);
  team.machines.set(index[4].sessionId, "cloud");
}
const example = layout && buildie && atomExample(team, buildie, reports, layout, logs);
if (layout) for (const t of [...reports, layout]) team.machines.set(t.sessionId, "cloud");
import.meta.hot?.dispose(() => {
  example?.dispose();
  team.servers.dispose();
});
const memory = new Map<string, MemoryFile[]>();
const drafts = new Map<string, Draft>();
const schedules: { automations: Entry[]; runs: Run[] } = {
  automations: [{
    id: "release-notes", creator: "Sam", enabled: true,
    spec: { ...recipe(projects[0].path), name: "Check release notes", assignee: "Sam",
      prompt: "Check the release notes against the latest desktop changes and flag missing items.",
      triggers: [trigger("Board")] },
  }], runs: [],
};

function runAutomation(entry: Entry, position: number) {
  const { id, spec } = entry;
  const project = projects.find(p => p.path === spec.project);
  const source = spec.triggers[position];
  if (!entry.enabled || !project || !source) throw new Error("This automation is unavailable.");
  const previous = spec.reuse && [...schedules.runs].reverse().find(r => r.automationId === id)?.sessionId;
  const existing = previous && index.find(t => t.sessionId === previous && !t.archived && t.projectPath === spec.project);
  if (existing && team.busy(existing)) throw new Error("The last thread is still running.");
  const target = existing || thread(spec.name, project, spec.harness, -1);
  const sessionId = target.sessionId;
  const at = new Date().toISOString();
  Object.assign(target, { status: "completed", modified: at, harness: spec.harness, model: spec.model, effort: spec.effort ?? "high", permissionMode: spec.stance });
  const events = logs.get(sessionId)!;
  const { event, reply } = sample(source, project.name);
  const text = reply + "\n\n_Local simulation. No files changed or messages sent._";
  const added = [
    chatEvent(target, events.length + 1, prompt(spec.prompt + "\n\n" + event)),
    chatEvent(target, events.length + 2, { type: "assistant_text", text, block: null }),
    chatEvent(target, events.length + 3, completed(text, 360)),
  ];
  events.push(...added);
  if (existing) {
    for (const event of added) void emit("agent_event", event);
  } else {
    team.register(target);
    index.unshift(target);
    setSessions(prev => [...prev, { ...target, events: structuredClone(events), olderBefore: null }]);
    void emit("session_created", { ...target });
  }
  schedules.runs.push({ id: crypto.randomUUID(), automationId: id, at, scheduledFor: null, sessionId, status: "succeeded",
    detail: source.source + " · Demo run" });
  team.refresh();
}
const previewRun = (schedule: Schedule) => new Date(Date.now() + (schedule.every ?? 60) * 60_000).toISOString();
if (count) {
  const id = crypto.randomUUID();
  drafts.set(id, {
    id, prompt: "Review the release notes", projectPath: projects[0].path, harness: "codex", model: models.codex[0].id,
    effort: "high", permissionMode: "auto", fast: false, useWorktree: false, created: new Date(now).toISOString(),
  });
}
const USAGE: SubscriptionUsage[] = [
  {
    harness: "claude_code",
    plan: "max",
    windows: [
      { label: "5-hour", remainingPercent: 64, resetsAt: new Date(now + 2.2 * 3_600_000).toISOString() },
      { label: "Weekly", remainingPercent: 81, resetsAt: new Date(now + 4 * DAY).toISOString() },
    ],
    checkedAt: new Date().toISOString(),
    unavailableReason: null,
  },
  {
    harness: "codex",
    plan: "pro",
    windows: [{ label: "Weekly", remainingPercent: 22, resetsAt: new Date(now + 2 * DAY).toISOString() }],
    checkedAt: new Date().toISOString(),
    unavailableReason: null,
  },
];

const pulls = pullPreview(team, marks, workspaces, number => {
  if (issue.pullRequests.includes(number)) {
    issue.state = issue.states.find(s => s.kind === "completed") ?? issue.state;
    issue.updatedAt = new Date().toISOString();
  }
});

function currentWorkspace(item: SessionIndexItem) {
  if (item.branch === handoff.branch) return pulls.read(item.sessionId, handoff.number)?.repo ?? workspaces.get(item.cwd);
  return workspaces.get(item.cwd);
}

// The mock keeps the same session store and working files across simulated moves.
const sessionStores = new Map<string, DeviceId>();
function answer(cmd: string, args: Record<string, unknown>, server: DeviceId = "local"): unknown {
  const item = index.find(i => i.sessionId === args.sessionId);
  if (cmd.includes("page") || cmd === "create_slide_deck") {
    const result = documentCommand(cmd, args);
    if (result !== undefined) return result;
  }
  const path = String(args.cwd ?? args.path ?? "");
  const context = item ?? index.find(i => i.projectPath === path && i.branch === args.branch) ??
    index.find(i => i.cwd === path || path.startsWith(i.cwd + "/"));
  const repo = context && currentWorkspace(context);
  if (cmd.startsWith("board_")) return boardCommand(cmd, args);
  if (cmd.startsWith("browser_")) return browserCommand(cmd, args, context, repo);
  if (context && repo) {
    if (cmd.startsWith("terminal_")) return terminalCommand(cmd, args, context, repo);
    const result = repoCommand(cmd, args, context, repo, marks);
    if (result !== undefined) return result;
  }
  switch (cmd) {
    case "plugin:window|is_focused": return true;
    case "get_issue": return issue;
    case "update_issue":
      issue.state = issue.states.find(s => s.id === args.stateId) ?? issue.state;
      if (args.priority) issue.priority = args.priority as typeof issue.priority;
      return issue;
    case "read_canvas_document": return savedCanvas ??= JSON.stringify(welcomeDocument());
    case "save_canvas_document":
      savedCanvas = String(args.content);
      return null;
    case "list_local_servers": return [{ port: 5173, process: "vite", mine: true, share: null }];
    case "context_breakdown": return { usedTokens: 12400, maxTokens: 200000, categories: [
      { id: "system", name: "Instructions", kind: "used", tokens: 3600 },
      { id: "messages", name: "Messages", kind: "used", tokens: 8800 },
      { id: "free", name: "Free space", kind: "free", tokens: 187600 },
    ] };
    case "list_automations": return structuredClone(schedules);
    case "preview_automation": return previewRun(args.schedule as Schedule);
    case "save_automation": {
      const id = String(args.id ?? crypto.randomUUID());
      const spec = args.spec as Recipe;
      const existing = schedules.automations.find(a => a.id === id);
      if (existing) existing.spec = spec;
      else schedules.automations.unshift({ id, spec, enabled: true, creator: "Me" });
      return id;
    }
    case "enable_automation": {
      const entry = schedules.automations.find(a => a.id === args.id);
      if (entry) entry.enabled = Boolean(args.enabled);
      return null;
    }
    case "run_automation": {
      const entry = schedules.automations.find(a => a.id === args.id);
      if (entry) runAutomation(entry, Number(args.index));
      return null;
    }
    case "delete_automation":
      schedules.runs = schedules.runs.filter(r => r.automationId !== args.id);
      schedules.automations = schedules.automations.filter(a => a.id !== args.id);
      return null;
    case "draft_automation": {
      const first = logs.get(String(args.sessionId))?.find(e => e.payload.type === "user_message")?.payload;
      const prompt = first?.type === "user_message" ? first.text : "";
      return { prompt, firstPrompt: prompt, error: null };
    }
    case "list_drafts": return [...drafts.values()];
    case "save_draft": {
      const draft = args.draft as Draft;
      drafts.set(draft.id, draft);
      return null;
    }
    case "delete_draft":
      drafts.delete(String(args.id));
      return null;
    case "list_servers": return team.servers.list;
    case "wake_server": return team.servers.wake(String(args.server));
    case "list_projects": return params.get("project") === "none" ? [] : projects;
    case "list_session_index_items": return index.filter(i => (sessionStores.get(i.sessionId) ?? "local") === server && i.archived === Boolean(args.archived));
    case "session_index_item": return item ?? null;
    case "get_session_by_id": return item ? { ...item, events: logs.get(item.sessionId), olderBefore: null } : null;
    case "detach_session":
      if (!item) return null;
      item.parentSessionId = null;
      item.hidden = false;
      team.refresh();
      return { ...item };
    case "set_session_flags":
      if (!item) return null;
      for (const key of ["pinned", "aside", "archived", "hidden"] as const) {
        if (typeof args[key] === "boolean") item[key] = args[key];
      }
      team.refresh();
      return { ...item };
    case "switch_session_agent": {
      if (!item || team.busy(item)) throw new Error("Stop the current turn before switching agents.");
      const pick = args.pick as SessionIndexItem;
      Object.assign(item, { harness: pick.harness, model: pick.model, effort: pick.effort,
        permissionMode: pick.permissionMode, fast: pick.fast });
      const atom = team.atomFor(item.sessionId);
      if (atom) atom.harness = item.harness;
      team.notify(item, "Handed off to " + AGENT_NAMES[item.harness], "agent");
      team.refresh();
      return { ...item };
    }
    case "rename_session":
      if (item) {
        item.title = String(args.title);
        team.refresh();
        void emit("session_title", { sessionId: item.sessionId, title: item.title, titleLocked: true });
      }
      return null;
    case "mark_session_read":
      if (item && item.status !== "in_progress") item.status = args.read ? "idle" : "completed";
      team.refresh();
      return null;
    case "delete_session":
      if (item) { cancelRun(item.sessionId); index.splice(index.indexOf(item), 1); team.cancelMove(item); }
      return null;
    case "fork_session": {
      if (!item) throw new Error("Thread not found");
      const sessionId = String(args.forkId);
      const date = new Date().toISOString();
      const fork: SessionIndexItem = { ...item, sessionId, forkFrom: item.sessionId, title: "Fork of " + item.title,
        pinned: false, archived: false, aside: false, status: "idle", created: date, modified: date };
      const events = (logs.get(item.sessionId) ?? []).map(event => ({ ...event, sessionId }));
      logs.set(sessionId, events);
      team.register(fork);
      index.unshift(fork);
      team.refresh();
      return { ...fork, events, olderBefore: null };
    }
    case "interrupt_session": {
      if (!item || item.status !== "in_progress") return null;
      const events = logs.get(item.sessionId)!;
      cancelRun(item.sessionId);
      const stopped = chatEvent(item, events.length + 1, completed(null, 0));
      events.push(stopped);
      item.status = "idle";
      team.refresh();
      void emit("agent_event", stopped);
      void emit("session_status", { sessionId: item.sessionId, status: item.status, modified: null });
      team.drain(item);
      return null;
    }
    case "send_msg": {
      const project = projects.find(p => p.path === args.cwd) ?? projects[0];
      const sessionId = String(args.sessionId);
      if (example?.id === sessionId) example.finish();
      const text = String(args.prompt);
      const harness = args.harness as Harness;
      const current = item ?? thread(text, project, harness, -1, sessionId);
      if (team.moving.has(sessionId)) {
        current.status = "in_progress";
        team.cancelMove(current);
        team.notify(current, "Handoff interrupted", "unplug");
      }
      current.modified = new Date().toISOString();
      current.status = "in_progress";
      current.forkFrom = null;
      current.model = String(args.model);
      current.harness = harness;
      const events = logs.get(sessionId)!;
      const event = chatEvent(current, events.length + 1, prompt(text));
      events.push(event);
      if (item) void emit("agent_event", event);
      else {
        current.branch = String(args.branch ?? "main");
        sessionStores.set(sessionId, server);
        team.machines.set(sessionId, server);
        team.register(current);
        if (args.useWorktree) current.worktreeName = team.code(current)?.toLowerCase() ?? current.branch;
        else if (args.existingWorktree) current.worktreeName = String(args.existingWorktree).split("/").pop() ?? null;
        index.unshift(current);
      }
      team.run(current, text);
      return { snapshot: item ? null : { ...current, events, olderBefore: null }, issues: current.issues, queued: null };
    }
    case "atom_list": return { atoms, root: "/demo/atoms", sharedFolder: null, board: false };
    case "atom_create": {
      const id = crypto.randomUUID();
      team.register(addAtom(id, String(args.name), args.harness as Harness, String(args.look)));
      return id;
    }
    case "atom_write_memory":
      memory.set(String(args.id), [{ path: String(args.path), text: String(args.text), modified: new Date().toISOString() }]);
      return null;
    case "atom_memory": return memory.get(String(args.id)) ?? [];
    case "pr_marks": return marks.filter(m => index.some(i => i.projectPath === args.cwd && i.branch === m.headRefName));
    case "list_models": return models[args.harness as Harness] ?? [];
    case "subscription_usage": return USAGE;
    case "token_activity": {
      const today = Math.floor(now / DAY) * 24;
      const hours = Array.from({ length: 30 }, (_, day) =>
        [10, 14, 17].map(h => [today - day * 24 + h, 1_500_000 + ((day * 7 + h) % 11) * 400_000]),
      ).flat();
      return { byCwd: [{ cwd: projects[0].path, hours }], undated: 0 };
    }
    case "list_acp_agents": return { agents: [], error: null };
    case "get_feature_flags": return { pagesEnabled: true, canvasEnabled: true };
    case "get_integrations": return { linear: null, github: null };
    case "chromium_status": return { state: "ready", version: "Demo", sizeBytes: 0 };
    case "agent_availability": return Object.keys(models).map(harness => ({ harness, available: true, label: harness, reason: "" }));
    case "work_status": return { dirty: 0, branch: "main", upstream: null, ahead: 0, defaultBranch: "main", aheadOfBase: 0 };
    case "changes_since": return { base: "a", head: "b", files: [], added: 0, removed: 0 };
    case "head_tree": return "tree";
    case "list_branches":
    case "fetch_branches":
      return { current: "main", branches: ["main", "release"], worktreeBases: ["origin/main", "release"], defaultBase: "origin/main", dirty: 0 };
    default: return /^(list_|log_|browser_tabs|prs_for_branch|check_agent_updates|search_files)/.test(cmd) ? [] : null;
  }
}

mockWindows("main");
mockConvertFileSrc("macos");
const internals = (window as unknown as { __TAURI_INTERNALS__: { convertFileSrc: (path: string) => string } }).__TAURI_INTERNALS__;
const convert = internals.convertFileSrc;
internals.convertFileSrc = path => path === welcomeFrame ? welcomeImage : convert(path);
mockIPC(async (cmd, args) => {
  const a = (args ?? {}) as Record<string, unknown>;
  const server = devices.find(device => device.id === a.server)?.id;
  const result = cmd === "server_invoke" ? answer(String(a.cmd), a.args as Record<string, unknown> ?? {}, server) : answer(cmd, a);
  return structuredClone(await result);
}, { shouldMockEvents: true });

const { default: App } = await import("@/App");
setSessions(index.filter(item => !item.archived).concat(reports).map(item => ({
  ...item, events: structuredClone(logs.get(item.sessionId)!), olderBefore: null,
})));
const { setPlan } = await import("@/lib/plan");
const { openDoc } = await import("@/hooks/useDocs");
if (count > 3) setPlan(index[3].sessionId, "# Keyboard navigation\n\n1. Keep focus in the list.\n2. Skip disabled items.\n3. Run the keyboard tests.");
if (count > 8) openDoc(index[8].sessionId, index[8].cwd + "/docs/quickstart.md");

const { threadTeamUI } = await import("./ThreadTeamUI");
const teamUI = threadTeamUI(team, item => workspacePulls(item, marks, currentWorkspace(item)?.changes ?? []));
const { threadPullPanel } = await import("./ThreadPullPanel");
const pullUI = threadPullPanel(team, pulls);
import.meta.hot?.dispose(() => pulls.dispose());
const { ThreadSearch } = await import("@/components/workspace/ThreadSearch");
function Search(props: PreviewSearchProps) {
  return <ThreadSearch {...props} managed={team.threads} code={team.code} files={item => Array.from(currentWorkspace(item)?.files.keys() ?? [])}
    choosePull={pulls.choose} pulls={item => branchPulls(item, marks)} />;
}

const { ThreadActivity } = await import("@/components/workspace/ThreadActivity");
const { ThreadHero, WorkspaceIdentity } = await import("@/components/workspace/ThreadHero");
const { atomConversation } = await import("./AtomConversation");
const conversation = atomConversation(team, example, layoutPull, pulls, pullUI.PullAction);
const { ToastStack, useToastDesign } = await import("@/components/workspace/ToastStack");
const { draftTitle } = await import("@/hooks/useDrafts");
function Notices({ cards }: { cards: PreviewNotice[] }) {
  const [design] = useToastDesign();
  return <ToastStack design={design} cards={cards.map(card => {
    const { sessionId, kind } = card.notice;
    const draft = drafts.get(sessionId);
    if (draft) return { ...card, context: draftTitle(draft) };
    const thread = index.find(t => t.sessionId === sessionId);
    if (!thread) return card;
    const project = projects.find(p => p.path === thread.projectPath)?.name;
    const pr = kind === "pr" && branchPulls(thread, marks)[0];
    const ambiguous = index.some(t => t.title === thread.title && t.projectPath !== thread.projectPath && !t.archived);
    const source = pr ? (project ?? "") + "#" + pr.number : ambiguous && project;
    const context = source && !thread.title.includes(source) ? thread.title + " · " + source : thread.title;
    return { ...card, context };
  })} />;
}

if (params.has("toasts") && count >= 3) {
  const draft = [...drafts.values()][0];
  const [, completedThread, pullRequest] = index;
  const timers = [
    setTimeout(() => pushNotice({ kind: "draft-saved", sessionId: draft.id, label: "Saved as draft" }), 600),
    setTimeout(() => pushNotice({ kind: "pr", sessionId: pullRequest.sessionId, label: "Ready to merge" }), 1400),
    setTimeout(() => pushNotice({ kind: "completed", sessionId: completedThread.sessionId, label: "Done" }), 2200),
  ];
  import.meta.hot?.dispose(() => timers.forEach(clearTimeout));
}
let played = false;
const linkedPull = marks.find(pr => pr.number === Number(params.get("pr")));
const threadRef = params.get("thread");
const linkedThread = linkedPull ? index.find(t => t.branch === linkedPull.headRefName)
  : threadRef ? index.find(t => t.sessionId === threadRef || team.code(t) === threadRef) : undefined;
let pendingLink = !!linkedThread;
let playedAtom = params.get("atom") === "ready" || pendingLink;
let autoplay = params.has("decision") || params.has("stream") || params.has("atom") || pendingLink;
function Hero(props: PreviewHeroProps) {
  const open = useContext(PreviewNavigation);
  useEffect(() => {
    for (const { id } of team.servers.list) void emit("server_event", { server: id, event: "projects_changed", payload: null });
  }, []);
  useEffect(() => {
    if (!pendingLink || !linkedThread || props.selected !== (linkedThread.parentSessionId ?? linkedThread.sessionId)) return;
    pendingLink = false;
    if (!linkedPull) {
      if (linkedThread.parentSessionId) open(linkedThread.sessionId);
      return;
    }
    const data = pulls.read(linkedThread.sessionId, linkedPull.number);
    const commit = data?.state.commits.find(c => c.hash === params.get("commit"));
    if (data && commit) pulls.reveal(data, commit.hash);
    else pulls.choose(linkedThread.sessionId, linkedPull.number);
    open(linkedThread.sessionId, "pr");
  }, [props.selected, open]);
  useLayoutEffect(() => {
    if (example && props.selected === example.id && !playedAtom) {
      playedAtom = true;
      example.replay();
    }
  }, [props.selected]);
  useEffect(() => {
    if (played || !first) return;
    if (autoplay && !props.selected && props.atoms.length) {
      autoplay = false;
      requestAnimationFrame(() => {
        props.onSelect(linkedThread?.parentSessionId ?? linkedThread?.sessionId ??
          (params.has("atom") ? atoms[0].sessionId : first.sessionId));
      });
      return;
    }
    if (props.selected !== first.sessionId) return;
    played = true;
    if (params.has("decision") || params.has("pr") || team.busy(first) || first.modified !== new Date(now).toISOString()) return;
    void playback(first, logs.get(first.sessionId)!, true).then(() => { team.refresh(); team.drain(first); });
    team.refresh();
  }, [props.selected, props.onSelect, props.atoms.length]);
  const roster = props.atoms.map(atom => ({ ...atom, harness: team.atomFor(atom.sessionId)?.harness ?? atom.harness, role: atomPreview(logs.get(atom.sessionId)) ?? atom.role }));
  return <ThreadHero {...props} atoms={roster} />;
}

const root = ReactDOM.createRoot(document.getElementById("root")!);
root.render(
  <WorkspacePreview value={{ demo: true, ComposerUsage, Automations: WorkspaceAutomations, startOnAutomations: params.has("automations"), ...teamUI, ...pullUI, isAtom: id => !!team.atomFor(id), isManaged: t => !t.archived && !!team.atomFor(t.parentSessionId), Hero, Search, Notices, Settings: WorkspaceIdentity, Activity: ThreadActivity, ...conversation,
    atomSession: id => atoms.find(a => a.id === id)?.sessionId }}>
    <App />
  </WorkspacePreview>
);
import.meta.hot?.dispose(() => root.unmount());
