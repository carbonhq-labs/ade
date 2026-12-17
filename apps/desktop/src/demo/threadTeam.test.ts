import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Atom } from "@/components/atoms/types";
import { dismissNotice, getNotices } from "@/hooks/useNotices";
import { getSession, setSessions } from "@/lib/sessionStore";
import { buildTranscript } from "@/lib/transcript";
import type { AgentEvent, Project, SessionIndexItem as Thread } from "@/types/events";
import { atomExample } from "./atomExample";
import { chatEvent, chatHistory, completed, layoutChat, reportChats } from "./threadChats";
import { formatAtomReply } from "@/lib/atomReply";
import { cancelRun } from "./threadPlayback";
import { createTeam, threadCode } from "./threadTeam";

vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(async () => {}) }));

function setup(dirtyFiles?: () => number) {
  const projects = ["ade", "forge"].map(name => ({
    name, code: name === "ade" ? "ADEB" : "FRG", path: "/demo/" + name,
    folders: [], icon: null, color: null, pinned: false, space: null, remote: null, lastSelected: new Date().toISOString(),
  }));
  const logs = new Map<string, AgentEvent[]>();
  function create(title: string, project: Project) {
    const sessionId = crypto.randomUUID();
    logs.set(sessionId, []);
    return { sessionId, title, harness: "codex", branch: "main", status: "idle", projectPath: project.path } as Thread;
  }
  const parent = create("Buildie", projects[0]);
  const atom = { name: parent.title, sessionId: parent.sessionId } as Atom;
  const index = [parent];
  const stop = (id: string) => {
    cancelRun(id);
    index.find(t => t.sessionId === id)!.status = "idle";
  };
  const team = createTeam({ index, logs, projects, atoms: [atom], create, stop, dirtyFiles });
  const events = (t: Thread) => logs.get(t.sessionId)!;
  return { team, parent, events, logs, create, start: (title: string) => team.start(atom, projects[0], title) };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  setSessions([]);
  for (const n of getNotices()) dismissNotice(n.sessionId);
  vi.useRealTimers();
});

it("keeps one Atom conversation as it starts, stops and inspects independent threads", async () => {
  const { team, parent, events } = setup();
  team.run(parent, "Start two threads to review the release and test forge");
  const [review, test] = team.threads(parent.sessionId);
  expect([review.title, test.title]).toEqual(["review the release", "test forge"]);
  expect(test.projectPath).toBe("/demo/forge");
  expect(events(test)[0].payload).toMatchObject({ type: "user_message", from: { sessionId: parent.sessionId } });
  await vi.advanceTimersByTimeAsync(2200);
  team.run(parent, "Stop thread 1");
  expect(review.status).toBe("idle");
  expect(test.status).toBe("in_progress");
  await vi.runAllTimersAsync();
  team.run(parent, "Inspect thread 2");
  await vi.runAllTimersAsync();
  expect(events(parent).at(-1)?.payload).toMatchObject({ finalText: expect.stringContaining("8 tests passed") });
  expect(team.index).toHaveLength(3);
});

it("queues sibling messages in order and attributes the sender across machines", async () => {
  const { team, start, events } = setup();
  const a = start("Release");
  const b = start("Docs");
  await vi.runAllTimersAsync();
  team.handoff(a, "cloud");
  await vi.runAllTimersAsync();
  team.send(b, "Run a subagent: Check links");
  team.message(a, b, "First update");
  team.message(a, b, "Second update");
  expect(team.queued.get(b.sessionId)).toHaveLength(2);
  await vi.runAllTimersAsync();
  const messages = events(b).map(e => e.payload).filter(p => p.type === "user_message");
  expect(messages.slice(-2).map(p => p.text)).toEqual(["First update", "Second update"]);
  expect(messages.at(-1)?.from).toEqual({ title: "Release", sessionId: a.sessionId, machine: "Cloud" });
  expect(events(b).filter(e => e.subagent).map(e => e.payload.type)).toEqual([
    "subagent_started", "subagent_progress", "subagent_completed",
  ]);
  expect(team.agentHistory(b.sessionId)).toEqual([
    { id: expect.any(String), number: 1, title: "Check links", ts: expect.any(String) },
  ]);
  expect(team.agentHistory(a.sessionId)).toEqual([]);
  expect(buildTranscript(events(b)).turns).toHaveLength(4);
});

it("keeps the local worktree across cloud moves and leaves it alone on cancellation", async () => {
  const { team, start, events } = setup();
  const t = start("Review");
  await vi.runAllTimersAsync();
  const before = structuredClone(events(t));
  team.handoff(t, "worktree");
  await vi.runAllTimersAsync();
  const worktree = t.worktreeName;
  expect(worktree).toBeTruthy();
  expect(team.machine(t.sessionId).id).toBe("local");
  team.handoff(t, "cloud");
  expect(team.moving.get(t.sessionId)?.target).toBe("cloud");
  team.cancelMove(t);
  await vi.runAllTimersAsync();
  expect(team.machine(t.sessionId).id).toBe("local");
  team.handoff(t, "cloud");
  await vi.runAllTimersAsync();
  expect(team.machine(t.sessionId).id).toBe("cloud");
  team.handoff(t, "local");
  await vi.runAllTimersAsync();
  expect(team.machine(t.sessionId).id).toBe("local");
  expect(t.worktreeName).toBe(worktree);
  team.handoff(t, "checkout");
  await vi.runAllTimersAsync();
  expect(t.worktreeName).toBeNull();
  expect(events(t)).toEqual(before);
  expect(team.movesByTurn.get(before.at(-1)!.id)?.map(move => move.text)).toEqual([
    "Moved to a new worktree on Matthieu’s MacBook Pro",
    "Moved to Cloud",
    "Returned to Matthieu’s MacBook Pro in worktree " + worktree,
    "Returned to the current checkout on Matthieu’s MacBook Pro",
  ]);
});

it("keeps each completed move beside its turn, including the file count at the time", async () => {
  let count = 1;
  const { team, start, events } = setup(() => count);
  const t = start("Review");
  await vi.runAllTimersAsync();
  const first = events(t).at(-1)!.id;
  team.handoff(t, "devbox");
  expect(team.movesByTurn.size).toBe(0);
  await vi.runAllTimersAsync();
  team.send(t, "Check again");
  await vi.runAllTimersAsync();
  count = 2;
  team.handoff(t, "local");
  await vi.runAllTimersAsync();
  expect(team.movesByTurn.get(first)).toEqual([
    { machine: "devbox", text: "Moved to Devbox in the current checkout · /demo/ade has 1 file with uncommitted changes" },
  ]);
  expect(team.movesByTurn.get(events(t).at(-1)!.id)).toEqual([
    { machine: "local", text: "Returned to Matthieu’s MacBook Pro in the current checkout · /demo/ade has 2 files with uncommitted changes" },
  ]);
});

it("keeps Devbox online and requires a separate move after Mac Studio wakes", async () => {
  const { team, parent } = setup();
  const studio = () => team.servers.find("studio")?.status;
  expect(team.servers.find("devbox")?.status).toBe("connected");
  expect(studio()).toBe("disconnected");
  team.handoff(parent, "studio");
  expect(team.moving.size).toBe(0);
  const waking = team.servers.wake("studio");
  expect(studio()).toBe("waking");
  team.handoff(parent, "studio");
  expect(team.moving.size).toBe(0);
  await vi.advanceTimersByTimeAsync(1000);
  expect(team.servers.wake("studio")).toBe(waking);
  await vi.advanceTimersByTimeAsync(500);
  await waking;
  expect(studio()).toBe("connected");
  expect(team.machine(parent.sessionId).id).toBe("local");
  team.handoff(parent, "studio");
  await vi.runAllTimersAsync();
  expect(team.machine(parent.sessionId).id).toBe("studio");
});

it("blocks busy handoffs, supports cancellation and preserves the conversation both ways", async () => {
  const { team, start, events } = setup();
  const t = start("Check CI");
  team.handoff(t, "cloud");
  expect(team.moving.size).toBe(0);
  await vi.runAllTimersAsync();
  const before = structuredClone(events(t));
  team.handoff(t, "cloud");
  team.cancelMove(t);
  await vi.runAllTimersAsync();
  expect(getNotices()).toHaveLength(0);
  team.servers.wake("studio");
  await vi.runAllTimersAsync();
  for (const [id, label] of [
    ["cloud", "Continued in Cloud"], ["studio", "Continued on Mac Studio"],
    ["devbox", "Continued on Devbox"], ["local", "Continued on this Mac"],
  ] as const) {
    team.handoff(t, id);
    await vi.runAllTimersAsync();
    expect(team.machine(t.sessionId).id).toBe(id);
    expect(getNotices().at(-1)).toMatchObject({ sessionId: t.sessionId, label });
    expect(events(t)).toEqual(before);
  }
  expect(team.machine(t.sessionId).id).toBe("local");
});

it("understands the two sample tasks from the recording", async () => {
  const { team, parent } = setup();
  team.run(parent, "can you just start two fake tasks to show me how you work");
  expect(team.threads(parent.sessionId).map(t => t.title)).toEqual(["Review the latest changes", "Run the test suite"]);
  await vi.runAllTimersAsync();
});

it("formats project thread numbers independently of linked issues and pull requests", () => {
  expect(threadCode("ADEB", 6)).toBe("ADEB-6");
  expect(threadCode(undefined, 6)).toBe("#6");
  expect(threadCode("ADEB", undefined)).toBeNull();
});

it("assigns an Atom in its own folder a unique code alongside its project threads", async () => {
  const { team, start, parent } = setup();
  parent.projectPath = "/demo/atoms/buildie/Buildie";
  const child = start("Review");
  team.register(parent);
  expect(team.projectFor(parent)?.name).toBe("ade");
  expect(team.code(parent)).toBe("ADEB-2");
  expect(team.code(child)).toBe("ADEB-1");
  expect(team.code(start("Follow up"))).toBe("ADEB-3");
  await vi.runAllTimersAsync();
});

it("keeps thread codes stable across reordering and resolves them in Atom requests", async () => {
  const { team, start, parent, events } = setup();
  const first = start("Review");
  const next = start("Polish");
  expect(team.code(first)).toBe("ADEB-1");
  expect(team.code(next)).toBe("ADEB-2");
  expect(team.code(parent)).toBeNull();
  await vi.runAllTimersAsync();
  team.run(parent, "Inspect adeb-1");
  await vi.runAllTimersAsync();
  expect(events(parent).at(-1)?.payload).toMatchObject({ finalText: expect.stringContaining("[Review](thread:" + first.sessionId + ")") });
  first.archived = true;
  expect(team.code(start("Publish"))).toBe("ADEB-3");
  await vi.runAllTimersAsync();
});

it("links live results to their original threads and understands quoted instructions", async () => {
  const { team, parent, events } = setup();
  team.send(parent, formatAtomReply("What should I start on?", "Start two threads to check docs and test forge"));
  const children = team.threads(parent.sessionId);
  expect(children).toHaveLength(2);
  await vi.runAllTimersAsync();
  const replies = events(parent).flatMap(({ payload }) => payload.type === "assistant_text" ? [payload.text] : []);
  expect(replies).toHaveLength(2);
  for (const thread of children) {
    expect(replies.every(text => text.includes("(thread:" + thread.sessionId + ")"))).toBe(true);
  }
  expect(replies[1]).toContain("8 tests passed");
});

it("replays Buildie once per request, keeps reports readable and restores the original conversation on skip", async () => {
  const { team, parent, create, logs, events } = setup();
  const [map, survey, layout] = [...reportChats, layoutChat].map(chat => {
    const t = create(chat.title, team.projects[0]);
    t.parentSessionId = parent.sessionId;
    t.archived = chat !== layoutChat;
    (t.archived ? team.reports : team.index).push(t);
    logs.set(t.sessionId, chatHistory(t, chat, Date.now(), false));
    return t;
  });
  events(parent).push(chatEvent(parent, 1, { type: "assistant_text", text: "Hello", block: null }),
    chatEvent(parent, 2, completed("Hello", 0)));
  const sample = atomExample(team, parent, [map, survey], layout, logs);
  const original = structuredClone(events(parent));
  setSessions([...team.index, ...team.reports].map(t => ({ ...t, events: events(t), olderBefore: null })));
  sample.replay();
  expect(getSession(parent.sessionId)?.events).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(7500);
  expect(team.threads(parent.sessionId).filter(team.busy)).toEqual([map, survey]);
  expect(getSession(map.sessionId)?.events.at(-1)?.payload.type).toBe("tool_call_started");
  sample.finish();
  await vi.runAllTimersAsync();
  expect(getSession(parent.sessionId)?.events).toEqual(original);
  expect(getSession(map.sessionId)?.events).toEqual(events(map));
  expect(team.threads(parent.sessionId)).toEqual([layout]);
  expect(team.byId(map.sessionId)).toBe(map);
  sample.replay();
  await vi.advanceTimersByTimeAsync(23000);
  expect(team.threads(parent.sessionId).filter(team.busy)).toEqual([layout]);
  await vi.runAllTimersAsync();
  expect(sample.playing).toBe(false);
  expect(team.replaying.size).toBe(0);
  const { turns } = buildTranscript(getSession(parent.sessionId)!.events);
  expect(turns).toHaveLength(4);
  expect(turns.at(-1)?.finalText).toContain("carbonhq-labs/ade#66");
});
