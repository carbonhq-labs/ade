// Copies the most recent sessions of a Carbon home into node_modules/.cache, for
// demo/render-perf.html. Vite serves only files inside apps/desktop, and real
// transcripts must never be committed, so they land in an ignored cache.
//
//   node scripts/render-perf-fixtures.mjs [home=~/.carbon] [count=40] [longest=0]
//
// `longest` adds that many of the sessions with the most events, wherever they
// sit in time, for measuring a long transcript.

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const home = process.argv[2] ?? join(homedir(), ".carbon");
const count = Number(process.argv[3] ?? 40);
const longest = Number(process.argv[4] ?? 0);
const out = join(import.meta.dirname, "..", "node_modules", ".cache", "render-perf");

const index = JSON.parse(readFileSync(join(home, "sessions", "index.json"), "utf8"));
const picked = index
  .filter((item) => !item.hidden && existsSync(join(home, "sessions", `${item.sessionId}.jsonl`)))
  .sort((a, b) => b.modified.localeCompare(a.modified));
const lines = (item) => readFileSync(join(home, "sessions", `${item.sessionId}.jsonl`), "utf8").split("\n").length;
const chosen = new Set(picked.slice(0, count));
if (longest > 0) {
  for (const item of picked.map((item) => [item, lines(item)]).sort((a, b) => b[1] - a[1]).slice(0, longest)) chosen.add(item[0]);
}
const fixtures = [...chosen].map((item) => ({ ...item, archived: false, status: "idle" }));

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const item of fixtures) {
  copyFileSync(join(home, "sessions", `${item.sessionId}.jsonl`), join(out, `${item.sessionId}.jsonl`));
}
writeFileSync(join(out, "index.json"), JSON.stringify(fixtures));
console.log(`${fixtures.length} sessions copied to ${out}`);
