import { expect, it } from "vitest";
import { atomPreview } from "@/components/atoms/types";
import { buildTranscript } from "@/lib/transcript";
import { chatHistory, chats } from "./threadChats";

const thread = { sessionId: "demo", harness: "codex" as const };
const now = Date.parse("2026-12-15T12:00:00Z");

it.each(chats)("renders the conversation and the latest preview for $title", chat => {
  const events = chatHistory(thread, chat, now, false);
  const { turns } = buildTranscript(events, !!chat.working);
  expect(turns.length).toBeGreaterThan(1);
  expect(turns.map(turn => turn.finalText)).toEqual(chat.turns.map((turn, i) =>
    chat.working && i === chat.turns.length - 1 ? null : turn.reply));
  expect(turns.every(turn => turn.toolCalls > 0)).toBe(true);
  expect(turns.filter(turn => !turn.completed)).toHaveLength(chat.working ? 1 : 0);
  expect(atomPreview(events)).toBe(chat.turns.at(-1)!.reply.slice(0, 160));
  expect(Date.parse(events.at(-1)!.ts)).toBe(now);
});

it("closes the pending command and checklist in the settled version", () => {
  const chat = chats.find(chat => chat.working)!;
  const events = chatHistory(thread, chat, now, true);
  const { turns, todos } = buildTranscript(events);
  expect(turns.at(-1)?.finalText).toBe(chat.working?.finish);
  expect(turns.at(-1)?.completed).toBeTruthy();
  expect(todos).toEqual(chat.working!.checklist.map(content => ({ content, status: "completed" })));
});

it("covers all tool families and includes inspectable browser and canvas results", () => {
  const events = chats.flatMap(chat => chatHistory(thread, chat, now, false));
  const tools = new Set(events.flatMap(({ payload }) => payload.type === "tool_call_started" ? [payload.toolType] : []));
  expect([...tools].sort()).toEqual(["file_edit", "file_read", "mcp", "other", "search", "shell", "subagent_spawn", "web"]);
  expect(events.flatMap(({ payload }) => payload.type === "tool_call_completed" && payload.result.surface ?
    [payload.result.surface.kind] : [])).toEqual(expect.arrayContaining(["browser", "canvas"]));
});
