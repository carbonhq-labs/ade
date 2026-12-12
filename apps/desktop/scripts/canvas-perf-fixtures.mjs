// Copies a project's largest canvases under node_modules/.cache/canvas-perf for demo/canvas-perf.html,
// so no canvas is ever committed:  node scripts/canvas-perf-fixtures.mjs <project> [count]
import { copyFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [project, count = "5"] = process.argv.slice(2);
if (!project) throw new Error("usage: canvas-perf-fixtures.mjs <project> [count]");
const root = join(project, "canvases");
const found = [];
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    // Archived canvases are not what a reader opens.
    if (statSync(path).isDirectory()) { if (!name.startsWith(".")) walk(path); }
    else if (name.endsWith(".canvas.json")) found.push({ path, name: name.slice(0, -".canvas.json".length), size: statSync(path).size });
  }
};
walk(root);
const picked = found.sort((a, b) => b.size - a.size).slice(0, Number(count));
const out = new URL("../node_modules/.cache/canvas-perf/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
for (const { path, name } of picked) copyFileSync(path, join(out, `${name}.canvas.json`));
writeFileSync(join(out, "index.json"), JSON.stringify(picked.map(({ name }) => name)));
for (const { name, size } of picked) console.log(`${Math.round(size / 1e6)}MB  ${name}`);
