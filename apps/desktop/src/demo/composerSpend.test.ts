import { expect, it } from "vitest";
import { amount, conversationSpend, tokens, toolbarCost } from "./composerSpend";
import { chatEvent, chatHistory, chats, completed } from "./threadChats";

const thread = { sessionId: "test", harness: "codex" as const, model: "gpt-6.1-sol" };

it("keeps credit spend separate from the API estimate and reconciles token types", () => {
  const spend = conversationSpend(chatHistory(thread, chats[0], Date.now(), false), null);
  expect(toolbarCost(spend)).toBe("$1.27");
  expect(amount(spend.api)).toBe("$1,111.42");
  expect(spend.rows.map(row => row.billing)).toEqual(["credits", "key", "free"]);
  expect(spend.rows.reduce((sum, row) => sum + row.tokens, 0)).toBe(spend.total);
  expect([spend.cached, spend.writes, spend.input, spend.output].map(tokens)).toEqual(["1.3B", "22.2M", "22K", "2.6M"]);
  expect(spend.hit).toBe(98);
});

it("shows estimated API value until a turn spends credits", () => {
  const first = chatEvent(thread, 1, completed("Hello", 6000));
  const second = chatEvent({ ...thread, harness: "claude_code", model: "opus" }, 2, completed("Done", 3000));
  const initial = conversationSpend([first], null);
  expect(toolbarCost(initial)).toBe("$0.04");
  const next = conversationSpend([first, second], null);
  expect(next.api).toBe(initial.api);
  expect(toolbarCost(next)).toBe("$0.02");
  expect(next.rows.map(row => row.model)).toEqual(["GPT-6.1 Sol", "Claude Opus 5.5"]);
});

it("does not bill a greeting or an interrupted turn", () => {
  const spend = conversationSpend([
    chatEvent(thread, 1, completed("Hello", 0)),
    chatEvent(thread, 2, completed(null, 0)),
  ], null);
  expect(spend.total).toBe(691);
  expect(toolbarCost(spend)).toBe("Free");
});

it("counts only new spend after a thread is forked", () => {
  const before = chatEvent(thread, 1, completed("Earlier", 3000), "2026-12-01T10:00:00Z");
  const after = chatEvent(thread, 2, completed("Later", 6000), "2026-12-02T10:00:00Z");
  const fork = { created: "2026-12-02T08:00:00Z" };
  expect(conversationSpend([before, after], fork)).toEqual(conversationSpend([after], null));
});
