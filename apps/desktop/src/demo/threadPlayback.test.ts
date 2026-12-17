import { handoff } from "./handoff";
import { afterEach, expect, it, vi } from "vitest";
import { emit } from "@tauri-apps/api/event";
import { buildTranscript } from "@/lib/transcript";
import type { AgentEvent, SessionIndexItem } from "@/types/events";
import { chatEvent, chatHistory, chats, completed, decisionTurnKey, prompt } from "./threadChats";
import { cancelRun, playback } from "./threadPlayback";
import { repoCommand, workspace } from "./threadWorkspace";
import { terminalCommand } from "./threadTerminal";

vi.mock("@tauri-apps/api/event", () => ({ emit: vi.fn(async () => {}) }));

function session() {
  return { sessionId: crypto.randomUUID(), harness: "codex", cwd: "/demo/ade", projectPath: "/demo/ade",
    branch: chats[0].branch, title: chats[0].title, status: "idle" } as SessionIndexItem;
}

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("replays the live example, then commits its streamed reply once", async () => {
  vi.useFakeTimers();
  const item = session();
  const log: AgentEvent[] = [];
  const run = playback(item, log, true);
  await vi.advanceTimersByTimeAsync(1000);
  const active = buildTranscript(log, true);
  expect(log.flatMap(e => e.payload.type === "subagent_started" ? [e.payload.label] : []))
    .toEqual(["Subagent 1", "Subagent 2"]);
  expect(active.turns.at(-1)?.completed).toBeNull();
  expect(active.turns.at(-1)?.toolCalls).toBeGreaterThan(7);
  expect(item.status).toBe("in_progress");
  await vi.runAllTimersAsync();
  await run;
  const { turns } = buildTranscript(log);
  expect(turns).toHaveLength(1);
  expect(turns[0].finalText).toContain("161 Cloud tests");
  expect(log.filter(e => e.payload.type === "assistant_text")).toHaveLength(2);
  expect(log.some(e => e.payload.type === "delta")).toBe(false);
  expect(vi.mocked(emit).mock.calls.some(([, data]) => (data as AgentEvent)?.payload?.type === "delta")).toBe(true);
  expect(item.status).toBe("completed");
  expect(emit).toHaveBeenCalledWith("session_status", expect.objectContaining({ sessionId: item.sessionId, status: "completed" }));
});

it("reaches the same merge decision from playback and the decision shortcut", async () => {
  vi.useFakeTimers();
  const item = session();
  const chat = chats[0];
  const log = chatHistory(item, { ...chat, turns: chat.turns.slice(0, -1) }, Date.now() - 30000, false);
  const cards = (events: AgentEvent[]) => events.flatMap(({ payload }) =>
    payload.type === "tool_call_completed" && payload.result.structured ? [payload.result.structured] : []);
  const run = playback(item, log, true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(cards(log)).toEqual([{ file: "archive" }]);
  await vi.advanceTimersByTimeAsync(11000);
  expect(item.status).toBe("completed");
  await run;
  const shortcut = chatHistory(item, chat, Date.now(), false);
  expect(cards(log)).toEqual([{ file: "archive" }, { openedPull: handoff.number }]);
  expect(cards(shortcut)).toEqual(cards(log));
  for (const events of [log, shortcut]) {
    const key = buildTranscript(events).turns.at(-1)!.key;
    expect(decisionTurnKey(events, handoff.number)).toBe(key);
    expect(decisionTurnKey(events, 66)).toBeUndefined();
    const partial = events.slice(0, -1);
    expect(decisionTurnKey(partial, handoff.number)).toBeUndefined();
    expect(decisionTurnKey([...partial, chatEvent(item, events.length, completed(null, 500))], handoff.number)).toBeUndefined();
    const next = chatEvent(item, events.length + 1, prompt("Show the diff"));
    expect(decisionTurnKey([...events, next], handoff.number)).toBe(key);
  }
  const replies = (events: AgentEvent[]) => buildTranscript(events).turns.map(t => t.finalText);
  expect(replies(log)).toEqual(replies(shortcut));
});

it("stops an active reply without finishing it or interrupting a different thread", async () => {
  vi.useFakeTimers();
  const a = session();
  const b = session();
  const log = [chatEvent(a, 1, prompt("Test the branch"))];
  const runs = [playback(a, log), playback(b, [])];
  await vi.advanceTimersByTimeAsync(1300);
  cancelRun(a.sessionId);
  const atStop = log.length;
  await vi.runAllTimersAsync();
  await Promise.all(runs);
  expect(log).toHaveLength(atStop);
  expect(log.some(event => event.payload.type === "turn_completed")).toBe(false);
  expect(b.status).toBe("completed");
  expect(emit).not.toHaveBeenCalledWith("session_status", expect.objectContaining({ sessionId: a.sessionId, status: "completed" }));
});

it("uses the same changed file in chat, the file tree, the diff and the simulated terminal", async () => {
  const item = session();
  const repo = workspace(chats[0]);
  const call = (cmd: string, args = {}) => repoCommand(cmd, args, item, repo, []);
  expect(call("changes_since")).toMatchObject({ files: [{ path: handoff.source }], added: 3, removed: 1 });
  expect(call("list_dir", { dir: "apps/cloud/src" })).toContainEqual(expect.objectContaining({ path: handoff.source }));
  const { newText } = call("file_change", { path: handoff.source }) as { newText: string };
  expect(newText).toContain("preview.invites.get(user.id)");
  const shell = (cmd: string, args = {}) => terminalCommand("terminal_" + cmd, { id: "test", ...args }, item, repo);
  await shell("open");
  await shell("write", { data: "cat " + handoff.source + "\r" });
  const chunk = await shell("read", { offset: 0 }) as { data: string };
  expect(Buffer.from(chunk.data, "base64").toString().replaceAll("\r\n", "\n")).toContain(newText.trim());
  await shell("close");
});

it("keeps local document edits and refuses a stale save", () => {
  const item = session();
  const repo = workspace(chats.at(-1)!);
  const path = item.cwd + "/docs/quickstart.md";
  const read = () => repoCommand("read_doc", { path }, item, repo, []);
  const expectBase = read();
  expect(expectBase).toContain("pnpm dev");
  const save = (text: string) => repoCommand("save_doc", { path, text, expect: expectBase }, item, repo, []);
  expect(save("Updated")).toBe("saved");
  expect(save("Overwrite")).toBe("stale");
  expect(read()).toBe("Updated");
});
