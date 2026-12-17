import type { AgentEvent, ModelUsage, SessionSnapshot, Usage } from "@/types/events";

// Standard USD per million tokens, checked 2026-12-15. Cache writes use the short retention rate.
type Rates = [input: number, output: number, cached: number, write?: number];
const rates: Record<string, Rates> = {
  // https://developers.openai.com/api/docs/pricing
  "gpt-6.3-astra": [8, 40, 0.4, 10],
  "gpt-6.2-astra": [8, 40, 0.4, 10],
  "gpt-6.2-sol": [2, 10, 0.1, 2.5],
  "gpt-6.1-sol": [2, 10, 0.1, 2.5],
  "gpt-6.1-terra": [1, 5, 0.05, 1.25],
  "gpt-6-astra": [10, 50, 1, 12.5],
  "gpt-6-sol": [2, 10, 0.2, 2.5],
  "gpt-6-luna": [0.1, 0.5, 0.01, 0.125],
  "gpt-5.6-sol": [5, 30, 0.5, 6.25],
  "gpt-5.6-terra": [2, 12, 0.2, 2.5],
  "gpt-5.6-luna": [0.2, 1.2, 0.02, 0.25],
  "gpt-5.5": [5, 30, 0.5],
  "gpt-5.4": [2.5, 15, 0.25],
  "gpt-5.4-mini": [0.75, 4.5, 0.075],
  // https://platform.claude.com/docs/en/about-claude/pricing
  "claude-fable-5-2": [8, 40, 0.2, 10],
  "claude-fable-5-1": [10, 50, 0.25, 12.5],
  "claude-fable-5": [10, 50, 1, 12.5],
  "claude-opus-5-5": [4, 20, 0.2, 5],
  "claude-opus-5": [5, 25, 0.5, 6.25],
  "claude-opus-4-8": [5, 25, 0.5, 6.25],
  "claude-opus-4-7": [5, 25, 0.5, 6.25],
  "claude-opus-4-6": [5, 25, 0.5, 6.25],
  "claude-opus-4-5": [5, 25, 0.5, 6.25],
  "claude-sonnet-5-5": [2, 10, 0.1, 2.5],
  "claude-sonnet-5": [2, 10, 0.2, 2.5],
  "claude-sonnet-4-6": [3, 15, 0.3, 3.75],
  "claude-sonnet-4-5": [3, 15, 0.3, 3.75],
  "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.125],
  "claude-haiku-4-5": [1, 5, 0.1, 1.25],
  // https://docs.x.ai/developers/models/grok-4.7
  "grok-4.7": [2, 6, 0.5],
};

const aliases: Record<string, string> = {
  opus: "claude-opus-5-5", sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-5-5", fable: "claude-fable-5-1",
  gpt6_astra: "gpt-6-astra", gpt56_sol: "gpt-5.6-sol", gpt56_luna: "gpt-5.6-luna", gpt56_terra: "gpt-5.6-terra",
  gpt55: "gpt-5.5", gpt54: "gpt-5.4", gpt54_mini: "gpt-5.4-mini",
  "grok-4.7-build": "grok-4.7", "grok-4.7-latest": "grok-4.7",
};

function ratesFor(model: string): Rates | undefined {
  const id = model.toLowerCase().split("/").at(-1)!.replace(/(\[1m\]|-fast|-\d{8}|-\d{4}-\d{2}-\d{2})$/, "");
  const key = id.startsWith("claude-") ? id.replace(".", "-") : aliases[id] ?? id;
  return Object.hasOwn(rates, key) ? rates[key] : undefined;
}

type Spend = { tokens: number; usd: number };

function price(usage: Usage | ModelUsage, model: string, includesCache: boolean): Spend | null {
  const rate = ratesFor(model);
  if (!rate || usage.inputTokens == null || usage.outputTokens == null) return null;
  const [input, output, cached, write = input] = rate;
  const reads = usage.cachedInputTokens ?? 0;
  const writes = usage.cacheWriteTokens ?? 0;
  const fresh = Math.max(0, usage.inputTokens - (includesCache ? reads : 0));
  return {
    tokens: fresh + writes + usage.outputTokens,
    usd: (fresh * input + writes * write + reads * cached + usage.outputTokens * output) / 1e6,
  };
}

function delta(now: number | null | undefined, previous: number | null | undefined) {
  if (now == null) return null;
  return previous != null && previous <= now ? now - previous : now;
}

export function sessionSpend(events: AgentEvent[], session: SessionSnapshot | null) {
  if (!session) return null;
  const model = session.model || "";
  const created = Date.parse(session.created);
  const total = { tokens: 0, usd: 0 };
  const previous = new Map<string, ModelUsage>();
  const rows = new Map<string, { model: string; tokens: number; usd: number | null }>();
  let input = 0, output = 0, cached = 0, writes = 0;
  function record(usage: Usage | ModelUsage, id: string, includesCache: boolean, estimate: boolean) {
    const part = price(usage, id, includesCache);
    const reads = usage.cachedInputTokens ?? 0;
    const fresh = Math.max(0, (usage.inputTokens ?? 0) - (includesCache ? reads : 0));
    const written = usage.cacheWriteTokens ?? 0;
    const generated = usage.outputTokens ?? 0;
    input += fresh;
    output += generated;
    cached += reads;
    writes += written;
    const row = rows.get(id) ?? { model: id || "Unknown model", tokens: 0, usd: 0 };
    const cost = usage.costUsd ?? part?.usd;
    row.tokens += fresh + reads + written + generated;
    row.usd = cost == null || row.usd == null ? null : row.usd + cost;
    rows.set(id, row);
    if (estimate && part) {
      total.tokens += part.tokens;
      total.usd += part.usd;
    }
  }
  let agent: AgentEvent["harness"] | undefined;
  let lastCost: number | undefined;
  let reported: number | undefined;
  for (const { payload, ts, subagent, harness } of events) {
    if (subagent || payload.type !== "turn_completed") continue;
    if (agent !== harness) {
      previous.clear();
      lastCost = undefined;
      agent = harness;
    }
    const usage = payload.usage;
    if (!usage) continue;
    // A fork inherits the parent's counters, but only spends the difference after creation.
    const inherited = Date.parse(ts) < created;
    const billed = delta(usage.costUsd, lastCost);
    if (billed != null && usage.costUsd != null) {
      if (!inherited) reported = (reported ?? 0) + billed;
      lastCost = usage.costUsd;
    }
    if (usage.perModel?.length) {
      for (const row of usage.perModel) {
        const before = previous.get(row.model);
        previous.set(row.model, row);
        if (inherited) continue;
        record({
          ...row,
          costUsd: delta(row.costUsd, before?.costUsd),
          inputTokens: delta(row.inputTokens, before?.inputTokens),
          outputTokens: delta(row.outputTokens, before?.outputTokens),
          cachedInputTokens: delta(row.cachedInputTokens, before?.cachedInputTokens),
          cacheWriteTokens: delta(row.cacheWriteTokens, before?.cacheWriteTokens),
        }, row.model === "codex" ? usage.model ?? model : row.model, false, billed == null);
      }
    } else if (!inherited) {
      record({ ...usage, costUsd: billed }, usage.model ?? model, harness === "grok", billed == null);
    }
  }
  const hit = cached ? Math.round(100 * cached / (input + cached + writes)) : 0;
  return { model, total, reported, breakdown: { input, output, cached, writes, hit, rows: [...rows.values()] } };
}

export function costLabel(spend: ReturnType<typeof sessionSpend>, modelId: string, tokens?: number): string | null {
  const reported = spend?.reported;
  const total = spend?.total;
  if (reported != null) return dollars(reported + (total?.usd ?? 0));
  if (!tokens) return total?.usd ? dollars(total.usd) : null;
  // A loaded tail can miss earlier turns, while a fork can include its parent's counters.
  const covered = total && total.tokens <= tokens ? total : { tokens: 0, usd: 0 };
  const missing = tokens - covered.tokens;
  const rate = ratesFor(spend?.model || modelId);
  if (missing && !rate) return null;
  const usd = covered.usd + missing * (rate?.[0] ?? 0) / 1e6;
  return usd < 0.01 ? "<$0.01" : dollars(usd);
}

function dollars(usd: number) {
  return usd > 0 && usd < 0.01 ? "<$0.01" : `$${usd.toFixed(2)}`;
}
