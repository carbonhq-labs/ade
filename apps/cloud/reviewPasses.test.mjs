import { test } from "node:test";
import assert from "node:assert/strict";
import { planReview, readFindings, reviewBody } from "./reviewPasses.mjs";

const pins = { sha: "a".repeat(40), baseSha: "b".repeat(40) };
const config = { instructions: "Check permissions.", threshold: "high", investigate: false };
const mergeBase = "c".repeat(40);
const single = "@@ -0,0 +1 @@\n+return 1;\n";
const finding = { path: "a.js", line: 1, side: "RIGHT", severity: "low", confidence: "investigate",
  category: "maintainability", body: "The second check is unreachable." };
const reply = change => JSON.stringify({ findings: [{ ...finding, ...change }] });

function plan(files, spec = {}, checkout = {}) {
  return planReview({ ...pins, repo: "test/repo", pr: 5, baseRef: "main", total: files.length, paths: [],
    files: files.map(({ path, previous_filename }) => ({ filename: path, previous_filename, status: "modified" })), ...spec },
  { ...pins, files, rules: "Use transactions.", mergeBase, ...checkout }, config);
}

test("34 changed files reach the last defect, with trusted review rules on every pass", () => {
  const files = Array.from({ length: 34 }, (_, i) => ({ path: `${i}.js`,
    patch: `@@ -0,0 +1,2 @@\n+// ${"a".repeat(820)}\n+${i === 33 ? "return null.bad;" : "return 1;"}` }));
  const { passes, coverage } = plan(files);
  assert.ok(passes.length > 1 && passes.length <= 16);
  assert.deepEqual([...new Set(passes.flatMap(pass => pass.paths))], files.map(f => f.path));
  assert.deepEqual(coverage, { total: 34, reviewed: 34, passes: passes.length, completed: 0, skipped: [], incomplete: false, mergeBase });
  for (const pass of passes) {
    assert.ok(pass.prompt.length <= 15000);
    assert.match(pass.prompt, /Use transactions\./);
    assert.match(pass.prompt, /Check permissions\./);
    assert.match(pass.prompt, /No tools.*untrusted/);
  }
  assert.match(passes.at(-1).prompt, /RIGHT 2 \+return null\.bad/);
  const defect = { ...finding, path: "33.js", line: 2, body: "The null dereference throws." };
  assert.deepEqual(readFindings(reply(defect), JSON.parse(JSON.stringify(passes.at(-1)))), [defect]);
  assert.throws(() => readFindings(reply(defect), passes[0]));
});

test("renames use the GitHub filename and only changed lines on their original side", () => {
  const patch = ["diff --git a/old.js b/a.js", "--- a/old.js", "+++ b/a.js", "@@ -7,4 +10,3 @@ function test",
    " unchanged", "-bad", "-old", "+good", " last", "@@ -60 +72 @@", "---old", "+++new", "\\ No newline at end of file"].join("\n");
  const [pass] = plan([{ path: "a.js", previous_filename: "old.js", patch }]).passes;
  assert.match(pass.prompt, /7:10\s+unchanged/);
  assert.match(pass.prompt, /10:12\s+last/);
  assert.match(pass.prompt, /LEFT 60 ---old/);
  for (const [side, line] of [["LEFT", 8], ["LEFT", 9], ["RIGHT", 11], ["LEFT", 60], ["RIGHT", 72]]) {
    assert.deepEqual(readFindings(reply({ side, line }), pass), [{ ...finding, side, line }]);
  }
  for (const change of [{ line: 10 }, { line: 9 }, { line: 12 }, { line: 11, side: "LEFT" }, { line: 72, path: "old.js" }]) {
    assert.throws(() => readFindings(reply(change), pass));
  }
});

test("a large hunk and a single oversized line both retain their tails", () => {
  const patch = "@@ -0,0 +1,1601 @@\n" + "+const value = 0;\n".repeat(1600) + "+" + "🙂".repeat(12000) + "late_defect";
  const rules = ["AGENTS.md", "Root rule", "a".repeat(30000), "src/AGENTS.md", "Check transactions.",
    "b".repeat(4000), "src/data/AGENTS.md", "Check queries."].join("\n");
  const { passes, coverage } = plan([{ path: "a.js", patch }], {}, { rules });
  assert.equal(coverage.reviewed, 1);
  assert.equal(coverage.incomplete, false);
  assert.ok(passes.length > 3);
  assert.ok(passes.every(pass => pass.prompt.length <= 15000 && pass.prompt.isWellFormed()));
  for (const rule of ["Root rule", "Check transactions.", "Check queries."]) {
    assert.ok(passes.every(pass => pass.prompt.includes(rule)));
  }
  assert.match(passes.at(-1).prompt, /late_defect/);
  assert.deepEqual(readFindings(reply({ line: 1601 }), passes.at(-1)), [{ ...finding, line: 1601 }]);
  assert.throws(() => readFindings(reply({ line: 1 }), passes.at(-1)));
});

test("file count gaps, exclusions, failed checkout and truncated patches do not count as reviewed", () => {
  const files = [{ path: "dir/a", patch: single }, { path: "b", previous_filename: "dir/b", patch: single },
    { path: "c", reason: "Binary" }, { path: "d" }, { path: "e", patch: "@@ -0,0 +1,2 @@\n+truncated" },
    { path: "f", patch: single }];
  const { passes, coverage } = plan(files, { total: 8, paths: ["dir/"] }, { files: files.filter(f => f.path !== "d") });
  assert.deepEqual(passes[0].paths, ["f"]);
  assert.equal(coverage.reviewed, 1);
  assert.equal(coverage.total, 8);
  assert.equal(coverage.incomplete, true);
  assert.deepEqual(coverage.skipped.map(s => s.reason), ["2 files not returned by GitHub", "Excluded by path", "Excluded by path",
    "Binary", "No patch", "Invalid or incomplete diff"]);
  const summary = reviewBody({ ...coverage, completed: 1 }, []);
  assert.match(summary, /Incomplete coverage: 1\/8 files/);
  assert.match(summary, /2 files not returned/);
  assert.match(summary, /Binary/);
  assert.equal(plan(files.slice(-1), { total: 0 }).coverage.incomplete, true);
  assert.throws(() => plan(files, {}, { sha: "stale" }));
});

test("checkout-only changes are skipped exactly once even with a stale GitHub count", () => {
  const files = [{ path: "a.js", patch: single }];
  const extra = { path: "not-listed.js", reason: "Unexpected checkout change" };
  for (const total of [1, 2, 3]) {
    const { coverage, passes } = plan(files, { total }, { files: [...files, extra] });
    assert.equal(coverage.total, Math.max(total, 2));
    assert.equal(coverage.incomplete, true);
    assert.equal(coverage.reviewed, 1);
    assert.deepEqual(coverage.skipped.at(-1), extra);
    assert.equal(coverage.skipped.length, coverage.total - 1);
    assert.deepEqual(passes[0].paths, ["a.js"]);
  }
});

test("the 16 pass ceiling reports both partial files and untouched files", () => {
  const patch = "@@ -1,18000 +0,0 @@\n" + "-deleted line\n".repeat(18000);
  const files = [{ path: "start", patch: single }, { path: "large", patch }, { path: "end", patch: single }];
  const { coverage, passes } = plan(files);
  assert.equal(passes.length, 16);
  assert.ok(passes.every(pass => pass.prompt.length <= 15000));
  assert.equal(coverage.reviewed, 1);
  assert.equal(coverage.incomplete, true);
  assert.deepEqual(coverage.skipped, [{ path: "large", reason: "Partially reviewed: pass limit" }, { path: "end", reason: "Pass limit" }]);
  assert.match(reviewBody({ ...coverage, completed: 5 }, [finding]), /1 low.\nIncomplete coverage: 1\/3 files planned, 5\/16 passes/);
});

test("malformed or unsafe replies fail the whole pass without echoing the model", () => {
  const [pass] = plan([{ path: "a.js", patch: single }]).passes;
  assert.deepEqual(readFindings('{"findings":[]}', pass), []);
  assert.deepEqual(readFindings(reply(), pass), [finding]);
  for (const value of ["not json", "null", "[]", '{"findings":null}', '{"findings":[],"x":1}',
    JSON.stringify({ findings: [finding, null] }), JSON.stringify({ findings: Array(26).fill(finding) }),
    ...[{ path: "other" }, { line: "1" }, { line: 0 }, { side: "left" }, { severity: "critical" }, { category: "style" },
      { confidence: "possible" }, { body: "  " }, { body: "x".repeat(1201) }, { status: "resolved" },
      { body: "![x](https://example.test)" }, { body: "<img src=x>" }, { body: "Bearer abc" }, { body: "a\0b" },
      { body: "token=abc" }, { body: "ghp_" + "x".repeat(32) }].map(reply)]) {
    assert.throws(() => readFindings(value, pass), { message: "Invalid or unsafe review findings." });
  }
  assert.equal(readFindings(reply({ body: "@team check this." }), pass)[0].body, "@team check this.");
});

test("credentials and active content are kept out of prompts and summaries", () => {
  const fake = "ghp_" + "x".repeat(32);
  assert.doesNotMatch(plan([{ path: "a.js", patch: single }], {}, { rules: fake }).passes[0].prompt, /ghp_/);
  const { coverage, passes } = plan([{ path: "a.js", patch: single + "+" + fake },
    { path: "@team", reason: "Binary" }, { path: "![x](https://example.test)", reason: "Binary" }]);
  assert.equal(passes.length, 0);
  assert.equal(coverage.skipped[0].reason, "Possible credentials");
  const summary = reviewBody(coverage, [{ ...finding, body: fake }]);
  assert.doesNotMatch(summary, /ghp_|@team|example\.test/);
});
