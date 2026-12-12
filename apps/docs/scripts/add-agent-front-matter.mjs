import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import agentSearch from "../../web/src/lib/agent-search.json" with { type: "json" };

const agent = "agent:\n" + Object.entries(agentSearch)
  .map(([name, value]) => `  ${name}: ${JSON.stringify(value)}\n`)
  .join("");

const entries = await readdir("dist", { recursive: true, withFileTypes: true });
const files = new Set(entries.filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name)));

// Only page mirrors have an HTML counterpart. Skill files have their own schema.
for (const file of files) {
  if (!/\.mdx?$/.test(file)) continue;
  const stem = file.replace(/\.mdx?$/, "");
  if (!files.has(`${stem}.html`) && !files.has(join(stem, "index.html"))) continue;

  const markdown = await readFile(file, "utf8");
  const frontMatter = /^---\r?\n([\s\S]*?)^---\r?$/m.exec(markdown);
  if (frontMatter?.index === 0 && /^agent:/m.test(frontMatter[1])) continue;

  const body = frontMatter?.index === 0
    ? markdown.replace(/^---\r?\n/, `---\n${agent}`)
    : `---\n${agent}---\n\n${markdown}`;
  await writeFile(file, body);
}
