import type { AgentEvent, Harness, SessionSnapshot, Usage } from "@/types/events";
import { models } from "./composerModels";

type Billing = "credits" | "key" | "free";
type Row = { model: string; billing: Billing; tokens: number; usd: number };

import { amount } from "@/components/workspace/amount";
export { amount, tokens } from "@/components/workspace/amount";

export function toolbarCost({ credits, api }: { credits: number; api: number }) {
  const cost = credits || api;
  return cost ? amount(cost) : "Free";
}

function billing(model: string): Billing {
  if (model === "gpt-5.6-luna") return "free";
  return model.startsWith("gpt-") ? "key" : "credits";
}

function modelName(id: string) {
  if (id === "gpt-5.6-luna") return "GPT-5.6 Luna";
  if (id === "gpt-6.3-astra") return "GPT-6.3 Astra";
  const model = Object.values(models).flat().find(m => m.id === id);
  return model ? (model.provider === "anthropic" ? "Claude " : "") + model.label : id;
}

// These are simulated receipts for the workspace demo, independent of provider pricing.
export function receipt(model: string, input: number, cached: number, writes: number, output: number, usd: number): Usage {
  return {
    model, inputTokens: input, cachedInputTokens: cached, cacheWriteTokens: writes, outputTokens: output,
    totalTokens: input + cached + writes + output, costUsd: usd, reasoningTokens: null, contextWindow: null, perModel: [],
  };
}

export function turnReceipt(harness: Harness, selected: string | undefined, duration: number): Usage {
  const model = selected || models[harness]?.[0]?.id || harness;
  if (!duration) return receipt("gpt-5.6-luna", 512, 0, 0, 179, 0);
  const units = Math.max(1, Math.ceil(duration / 3000));
  return receipt(model, 840 * units, 26800 * units, 360 * units, 520 * units, units * 0.02);
}

export function conversationSpend(events: AgentEvent[], session: Pick<SessionSnapshot, "created"> | null) {
  const rows = new Map<string, Row>();
  let input = 0, cached = 0, writes = 0, output = 0, credits = 0, api = 0;
  for (const { payload, subagent, ts } of events) {
    if (subagent || payload.type !== "turn_completed" || !payload.usage) continue;
    if (session && ts < session.created) continue;
    const usage = payload.usage;
    const id = usage.model ?? "Unknown model";
    const row = rows.get(id) ?? { model: modelName(id), billing: billing(id), tokens: 0, usd: 0 };
    const cost = usage.costUsd ?? 0;
    row.tokens += usage.totalTokens ?? 0;
    row.usd += cost;
    rows.set(id, row);
    if (row.billing === "credits") credits += cost;
    if (row.billing === "key") api += cost;
    input += usage.inputTokens ?? 0;
    cached += usage.cachedInputTokens ?? 0;
    writes += usage.cacheWriteTokens ?? 0;
    output += usage.outputTokens ?? 0;
  }
  const total = input + cached + writes + output;
  const hit = cached ? Math.round(100 * cached / (input + cached + writes)) : 0;
  return { rows: [...rows.values()], total, credits, api, input, cached, writes, output, hit };
}
