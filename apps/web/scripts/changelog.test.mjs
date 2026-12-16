import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { appChangelog, parseChangelog } from "../src/lib/changelog-parse.ts";

const md = `## 1.2.0 · 2026-12-04 · notify

### New

- **Projects.** Chats sit inside their projects.
  [42 voters](https://carbonhq.sh/roadmap#projects)
- **Uncounted.** Named a card, never counted.
  [voters](https://carbonhq.sh/roadmap#crew)
- **Shown.** With a picture.
  ![](changelog/a.png)
  [1 voter](/roadmap#issues)

### Contributors

@matthieu-pm, @yogesharc, Jane Doe
- @lucasjlhuang, @YogeshArc

## 1.1.0 · 2026-12-01

### Fixed

- A plain one-liner.
`;

test("reads an item's vote line, its media and its title apart", () => {
  const [release] = parseChangelog(md);
  const [projects, uncounted, shown] = release.sections[0].items;
  assert.deepEqual(projects, {
    title: "Projects",
    body: "Chats sit inside their projects.",
    media: [],
    votes: { count: 42, roadmap: "projects" },
  });
  assert.equal(uncounted.votes, null);
  assert.equal(uncounted.body, "Named a card, never counted.");
  assert.deepEqual(shown.votes, { count: 1, roadmap: "issues" });
  assert.equal(shown.media.length, 1);
  assert.equal(shown.body, "With a picture.");
});

test("reads contributors, handles apart from plain names, each once", () => {
  const [release, older] = parseChangelog(md);
  assert.deepEqual(release.contributors, [
    { name: "matthieu-pm", github: "matthieu-pm" },
    { name: "yogesharc", github: "yogesharc" },
    { name: "Jane Doe", github: null },
    { name: "lucasjlhuang", github: "lucasjlhuang" },
  ]);
  assert.deepEqual(release.sections.map((s) => s.kind), ["new"]);
  assert.deepEqual(older.contributors, []);
  assert.equal(older.sections[0].items[0].votes, null);
});

test("parses the real changelog", () => {
  const file = readFileSync(new URL("../../desktop/CHANGELOG.md", import.meta.url), "utf8");
  const releases = parseChangelog(file);
  assert.ok(releases.length > 10);
  for (const release of releases) assert.ok(Array.isArray(release.contributors));
});

test("stable app history starts at 0.1.0 without changing the site or dropping beta history", () => {
  const site = parseChangelog(`## 0.3.0
## 0.2.1 · beta
## 0.2.0-beta.1
## 0.1.0
## 0.33.7 · beta
## 0.29.17 · 2026-10-01
`);
  const app = appChangelog(site);
  assert.deepEqual(app.filter((r) => !r.beta).map((r) => r.version), ["0.3.0", "0.1.0"]);
  assert.deepEqual(app.map((r) => r.version), site.map((r) => r.version));
  assert.equal(site.at(-1).beta, false);
});
