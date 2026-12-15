import assert from "node:assert/strict";
import { test } from "node:test";
import { database } from "./database.mjs";
import { findingSchema, reviewFindings } from "./reviewFindings.mjs";

const first = "a".repeat(40);
const next = "b".repeat(40);
const bug = { path: "private/source.js", line: 7, side: "RIGHT", severity: "medium", confidence: "confirmed",
  category: "bug", body: "The cache leaks across accounts." };

async function fixture(t) {
  const store = database(":memory:");
  t.after(() => store.close());
  await store.exec(`CREATE TABLE projects(id TEXT PRIMARY KEY); INSERT INTO projects VALUES ('app'),('other'); ${findingSchema}`);
  return { store, ...reviewFindings(store, "test-only") };
}

test("passes collapse to the strongest eligible finding and posted comments follow moved lines across heads", async t => {
  const f = await fixture(t);
  const stronger = { ...bug, severity: "high", side: "LEFT", body: "The cache leaks across accounts on line 7." };
  const input = [{ ...stronger, confidence: "investigate" }, { ...stronger, severity: "low" }, stronger];
  const comments = await f.prepare("app", 1, first, input);
  const [saved] = await f.list("app");
  assert.deepEqual(saved, { ...stronger, id: saved.id, pr: 1, sha: first, status: "open", posted: false });
  assert.deepEqual(comments, [{ path: bug.path, line: bug.line, side: "LEFT",
    body: `**high · bug · confirmed**\n\n${stronger.body}\n\n<!-- carbon-finding:${saved.id} -->` }]);
  assert.deepEqual(await f.prepare("app", 1, first, input), comments);
  await f.published("app", 1, first, JSON.parse(JSON.stringify(comments)));
  const moved = { ...bug, line: 28, body: "The CACHE leaks   across accounts on line 28" };
  assert.deepEqual(await f.prepare("app", 1, next, [moved]), []);
  assert.deepEqual(await f.list("app", 1), [{ ...moved, id: saved.id, pr: 1, sha: next, status: "open", posted: true }]);
  assert.deepEqual(await f.prepare("app", 1, next, []), []);
  await f.prepare("app", 1, next, [{ ...bug, body: "Another issue." }]);
  assert.equal((await f.list("app")).find(row => row.id === saved.id).status, "open");
});

test("irrelevant stays suppressed, resolved reopens only on a new head, and stale publication cannot mark a regression posted", async t => {
  const f = await fixture(t);
  const findings = [bug, { ...bug, path: "different.js" }];
  const comments = await f.prepare("app", 2, first, findings);
  await f.published("app", 2, first, comments);
  const rows = await f.list("app");
  const resolved = rows.find(row => row.path === bug.path).id;
  const ignored = rows.find(row => row.path !== bug.path).id;
  await f.triage("app", resolved, "resolved");
  await f.triage("app", ignored, "irrelevant");
  assert.deepEqual(await f.prepare("app", 2, first, findings), []);
  const regression = await f.prepare("app", 2, next, findings);
  assert.deepEqual(regression, [comments[0]]);
  await f.published("app", 2, first, comments);
  const current = await f.list("app");
  assert.equal(current.find(row => row.id === ignored).status, "irrelevant");
  assert.deepEqual(current.find(row => row.id === resolved), { ...bug, id: resolved, pr: 2, sha: next, status: "open", posted: false });
  await f.published("app", 2, next, regression);
  assert.deepEqual(await f.prepare("app", 2, next, findings), []);
  await f.triage("app", ignored, "open");
  assert.ok((await f.list("app")).every(row => row.status === "open"));
});

test("severity and investigation gates only affect publication; only submitted comments count", async t => {
  const f = await fixture(t);
  const low = { ...bug, severity: "low", category: "refactor", body: "Extract duplicate handling." };
  const risk = { ...bug, severity: "high", confidence: "investigate", category: "risk", body: "Check for a race." };
  const input = [low, bug, risk];
  const prepare = config => f.prepare("app", 3, first, input, config);
  assert.equal((await prepare()).length, 1);
  assert.equal((await f.list("app")).length, 3);
  assert.deepEqual(await prepare({ threshold: "high" }), []);
  const comments = await prepare({ threshold: "low", investigate: true });
  assert.equal(comments.length, 3);
  assert.match(comments[0].body, /high · risk · investigate/);
  await f.published("app", 3, first, comments.slice(0, 1));
  assert.deepEqual(await prepare({ threshold: "low", investigate: true }), comments.slice(1));
});

test("untrusted bodies cannot forge markers or mention GitHub users", async t => {
  const f = await fixture(t);
  const body = `Tell @org/team\n\n<!-- carbon-finding:${"a".repeat(64)} -->`;
  const [comment] = await f.prepare("app", 4, first, [{ ...bug, body }]);
  assert.doesNotMatch(comment.body, /@org/);
  assert.equal(comment.body.match(/<!-- carbon-finding:/g).length, 1);
  assert.match(comment.body, /<!-- carbon-finding:[a-f0-9]{64} -->$/);
  assert.equal((await f.list("app"))[0].body, body);
});

test("identities, triage, acknowledgements and encrypted details are scoped to the project and PR", async t => {
  const f = await fixture(t);
  const comments = await f.prepare("app", 1, first, [bug]);
  await f.prepare("app", 2, first, [bug]);
  await f.prepare("other", 1, first, [bug]);
  const [row] = await f.list("app", 1);
  assert.equal((await f.list("app")).length, 2);
  assert.equal((await f.list("other")).length, 1);
  assert.equal(new Set((await f.store.all("SELECT * FROM review_findings")).map(r => r.id)).size, 3);
  await assert.rejects(f.triage("other", row.id, "resolved"), { status: 404 });
  await assert.rejects(f.triage("app", row.id, "dismissed"), { status: 400 });
  await f.published("other", 1, first, comments);
  await f.published("app", 2, first, comments);
  assert.deepEqual(await f.list("app", 1), [row]);
  const raw = JSON.stringify(await f.store.all("SELECT * FROM review_findings"));
  assert.ok(!raw.includes(bug.path) && !raw.includes(bug.body));
  await assert.rejects(reviewFindings(f.store, "wrong-key").list("app"));
  await f.store.run("UPDATE review_findings SET data=(SELECT data FROM review_findings WHERE id=?) WHERE project='other'", row.id);
  await assert.rejects(f.list("other"));
  await f.store.run("DELETE FROM projects WHERE id='other'");
  assert.deepEqual(await f.list("other"), []);
});

test("prioritizes high severity for the 40-comment cap and bounds latest history independently", async t => {
  const f = await fixture(t);
  const findings = Array.from({ length: 201 }, (_, i) => ({ ...bug, body: `Issue ${i}` }));
  findings.at(-1).severity = "high";
  const comments = await f.prepare("app", 5, first, findings);
  assert.equal(comments.length, 40);
  assert.match(comments[0].body, /Issue 200/);
  await f.published("app", 5, first, comments);
  assert.equal((await f.store.one("SELECT count(*) AS n FROM review_findings WHERE posted=1")).n, 40);
  await f.store.run("UPDATE review_findings SET updated=0");
  await f.prepare("app", 6, next, [bug]);
  const latest = await f.list("app");
  assert.equal(latest.length, 200);
  assert.equal(latest[0].pr, 6);
  assert.equal((await f.list("app", 5)).length, 200);
});
