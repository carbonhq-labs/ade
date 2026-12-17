import { expect, it } from "vitest";
import type { AgentEvent, Harness, ModelUsage, SessionSnapshot, Usage } from "@/types/events";
import { costLabel, sessionSpend } from "./apiCost";

function estimate(model: string, tokens: number, ...events: AgentEvent[]) {
  const session = { model, created: "2026-12-01" } as SessionSnapshot;
  return costLabel(sessionSpend(events, session), model, tokens);
}

function turn(usage: Partial<Usage>, harness: Harness = "claude_code") {
  return { ts: "2026-12-02", harness, payload: { type: "turn_completed", usage } } as AgentEvent;
}

it("uses the input rate for totals alone and skips unpriced models", () => {
  expect(estimate("opus", 2_600_000)).toBe("$10.40");
  expect(estimate("gpt54_mini", 1_000_000)).toBe("$0.75");
  expect(estimate("openai/gpt-6.3-astra", 1)).toBe("<$0.01");
  expect(estimate("unknown", 1_000_000)).toBeNull();
  expect(estimate("opus", 0)).toBeNull();
  expect(estimate("unknown", 0, turn({ costUsd: 0 }))).toBe("$0.00");
});

it("prices reads, writes, outputs and only the missing part of a loaded tail", () => {
  const usage = { inputTokens: 100_000, outputTokens: 10_000, cacheWriteTokens: 20_000, cachedInputTokens: 500_000 };
  expect(estimate("opus", 230_000, turn(usage))).toBe("$1.20");
  expect(estimate("opus", 260_000, turn(usage), turn(usage))).toBe("$1.60");
  expect(estimate("opus", 100_000, turn(usage))).toBe("$0.40");
});

it("subtracts cached reads already included by Grok", () => {
  expect(estimate("grok-4.7", 600_000, turn({
    inputTokens: 1_000_000, cachedInputTokens: 500_000, outputTokens: 100_000,
  }, "grok"))).toBe("$1.85");
});

it("uses only the latest cumulative totals and prices the named models", () => {
  const cumulative = (model: string) => turn({ perModel: [
    { model, inputTokens: 100_000, outputTokens: 10_000, cachedInputTokens: 500_000 } as ModelUsage,
  ] });
  expect(estimate("gpt-6.1-sol", 110_000, cumulative("codex"), cumulative("codex"))).toBe("$0.35");
  expect(estimate("opus", 110_000, cumulative("claude-sonnet-4-5-20250929"))).toBe("$0.60");
});

it("keeps each model's price across cumulative Codex readings and agent changes", () => {
  const codex = (model: string, inputTokens: number) => turn({
    model, perModel: [{ model: "codex", inputTokens, outputTokens: 0 } as ModelUsage],
  }, "codex");
  const first = codex("gpt-6.1-sol", 100_000);
  const second = codex("gpt-6.3-astra", 200_000);
  expect(estimate("gpt-6.3-astra", 200_000, first, second)).toBe("$1.00");
  expect(estimate("opus", 300_000, first, second, turn({ costUsd: 0.5 }), turn({ costUsd: 1 }))).toBe("$2.00");
  expect(estimate("gpt-6.1-sol", 200_000, turn({ costUsd: 1 }), first)).toBe("$1.20");
});

it("uses the inherited counter as a baseline and restarts after a lower reading", () => {
  const reading = (inputTokens: number) => turn({
    perModel: [{ model: "opus", inputTokens, outputTokens: 0 } as ModelUsage],
  });
  const parent = { ...reading(100_000), ts: "2026-11-01" };
  expect(estimate("opus", 150_000, parent, reading(200_000), reading(50_000))).toBe("$0.60");
});

it("shows model totals and cache hits without counting cumulative turns twice", () => {
  const usage = (n: number) => turn({ costUsd: n, perModel: [{
    model: "opus", cachedInputTokens: 80*n, inputTokens: 15*n, cacheWriteTokens: 5*n, outputTokens: 20*n, costUsd: n,
  } as ModelUsage] });
  const session = { model: "opus", created: "2026-12-01" } as SessionSnapshot;
  const spend = sessionSpend([usage(1), usage(3), usage(1)], session);
  expect(spend?.breakdown).toEqual({
    input: 60, cached: 320, writes: 20, output: 80, hit: 80,
    rows: [{ model: "opus", tokens: 480, usd: 4 }],
  });
  expect(costLabel(spend, "opus")).toBe("$4.00");
});
