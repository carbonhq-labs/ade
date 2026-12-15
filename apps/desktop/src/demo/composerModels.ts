import type { Harness, Model } from "@/types/events";

function model(id: string, label: string, provider: string, supportsFast = false): Model {
  return {
    id, label, provider, supportsFast, arg: id, acceptsImages: true, secondary: false,
    efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high",
  };
}
const claude = [model("opus", "Opus 5.5", "anthropic", true), model("sonnet", "Sonnet 5.5", "anthropic")];
const codex = [model("gpt-6.1-sol", "GPT-6.1 Sol", "openai", true), model("gpt-6", "GPT-6", "openai", true)];
export const models: Record<Harness, Model[]> = {
  claude_code: claude, codex, fx: [...claude, ...codex], pi: [...codex, ...claude],
  vibe: [model("devstral", "Devstral", "mistral")],
  grok: [model("grok-4.7", "Grok 4.7", "xai", true)],
};
