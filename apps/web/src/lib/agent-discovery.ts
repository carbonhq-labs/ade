import agentSearch from "./agent-search.json";

export const agentMeta = Object.entries(agentSearch).map(([name, value]) => ({
  name: `agent:${name}`,
  content: value,
}));

const agentFrontMatter = "agent:\n" + Object.entries(agentSearch)
  .map(([name, value]) => `  ${name}: ${JSON.stringify(value)}`)
  .join("\n");

export function withAgentFrontMatter(markdown: string): string {
  if (markdown.startsWith("---\n")) {
    return `---\n${agentFrontMatter}\n${markdown.slice(4)}`;
  }
  return `---\n${agentFrontMatter}\n---\n\n${markdown}`;
}
