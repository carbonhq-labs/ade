import { handoff } from "./handoff";
import { afterEach, expect, it, vi } from "vitest";
import type { PrMark, SessionIndexItem } from "@/types/events";
import { chats, layoutChat } from "./threadChats";
import { workspace } from "./threadWorkspace";
import { mergeAnswer, pullPreview, toggleReview } from "./pullPreview";

function setup(chat = layoutChat, numbers = [66]) {
  const thread = { sessionId: "demo", title: chat.title, branch: chat.branch, cwd: "/demo", projectPath: "/demo" } as SessionIndexItem;
  const marks: PrMark[] = numbers.map(number => ({ number, headRefName: chat.branch, isDraft: false, state: "OPEN",
    checksState: "CLEAR", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN" }));
  const team = { byId: () => thread, refresh: vi.fn(), notify: vi.fn() };
  const onMerged = vi.fn();
  const preview = pullPreview(team, marks, new Map([[thread.cwd, workspace(chat)]]), onMerged);
  return { preview, marks, team, thread, onMerged, read: () => preview.read(thread.sessionId)! };
}

afterEach(() => { vi.useRealTimers(); });

it("shows the updated docs patch behind Buildie’s approval prompt", () => {
  const { read } = setup();
  const { pr, repo } = read();
  expect(pr).toMatchObject({ number: 66, additions: 3, deletions: 1 });
  expect(repo.changes.map(f => f.path)).toEqual(["CLAUDE.md"]);
  const patch = repo.versions.get("CLAUDE.md")!;
  expect(patch.oldText).toContain("three apps");
  expect(patch.newText).toContain("apps/cloud/");
  expect(patch.newText).not.toContain("apps/island/");
});

it("keeps a thread action bound to its PR while another PR is selected", () => {
  const { preview, thread, read } = setup(chats[0], [59, 56]);
  const id = thread.sessionId;
  preview.choose(id, 56);
  expect(preview.read(id, 59)?.pr.title).toBe(handoff.pullTitle);
  expect(preview.read(id, 99)).toBeUndefined();
  expect(read().pr.number).toBe(56);
  preview.choose(id, 59);
  expect(read().pr.number).toBe(59);
});

it("keeps drafts and in-flight reviews on their own PR when switching on the same branch", () => {
  vi.useFakeTimers();
  const { preview, team, thread, read } = setup(chats[0], [59, 56]);
  const first = read();
  first.state.comment = "Still typing";
  first.state.labels.push("desktop");
  first.state.reviewers.push("sam");
  preview.review(first);
  preview.review(first);
  first.state.level = "High";
  preview.choose(thread.sessionId, 56);
  const second = read();
  preview.record(second.state, "comment", "Looks good");
  vi.runAllTimers();
  expect(team.notify).toHaveBeenCalledTimes(1);
  expect(second.state).toMatchObject({ comment: "", labels: [], reviewers: [], review: "Not reviewed yet" });
  expect(second.state.activity.at(-1)?.text).toBe("Looks good");
  preview.choose(thread.sessionId, 59);
  expect(read().state).toMatchObject({ comment: "Still typing", labels: ["desktop"], reviewers: ["sam"] });
  expect(read().state.activity.at(-1)).toMatchObject({ kind: "review", text: expect.stringContaining("medium depth") });
});

it("blocks merging drafts and pending checks, then updates the shared mark once", () => {
  const { preview, marks, thread, read, team } = setup();
  const { pr } = read();
  const merge = () => preview.change(thread, pr.number, "merge");
  preview.change(thread, pr.number, "draft");
  merge();
  expect(read().pr).toMatchObject({ isDraft: true, state: "OPEN" });
  preview.change(thread, pr.number, "ready");
  marks[0].checksState = "RUNNING";
  merge();
  expect(read().pr).toMatchObject({ isDraft: false, state: "OPEN" });
  marks[0].checksState = "CLEAR";
  merge();
  merge();
  expect(marks[0].state).toBe("MERGED");
  expect(read().state.activity.filter(a => a.kind === "merged")).toHaveLength(1);
  expect(team.notify).toHaveBeenCalledTimes(1);
});

it("tracks guide sections separately from files and shares file state between tabs", () => {
  const { read, preview, thread } = setup(chats[0], [59, 56]);
  const { state, repo } = read();
  const path = repo.changes[0].path;
  toggleReview(state.display, path, true);
  expect(read().state.display.sections.has(path)).toBe(true);
  expect(read().state.display.collapsed.has(path)).toBe(true);
  expect(read().state.display.reviewed.has(path)).toBe(false);
  toggleReview(state.display, path, false);
  state.display.collapsed.delete(path);
  expect(read().state.display.reviewed.has(path)).toBe(true);
  preview.choose(thread.sessionId, 56);
  expect(read().state.display.reviewed.size).toBe(0);
  preview.choose(thread.sessionId, 59);
  expect(read().state.display.reviewed.has(path)).toBe(true);
  expect(read().state.display.collapsed.has(path)).toBe(false);
});

it("lets a closed demo PR reopen before it can merge or run a review", () => {
  const { preview, read, thread, team } = setup();
  const { pr } = read();
  preview.change(thread, pr.number, "close");
  preview.change(thread, pr.number, "merge");
  preview.review(read());
  expect(preview.closed(pr.number)).toBe(true);
  expect(team.notify).not.toHaveBeenCalled();
  expect(read().state.review).toBe("Not reviewed yet");
  preview.change(thread, pr.number, "reopen");
  preview.change(thread, pr.number, "merge");
  expect(read().pr.state).toBe("MERGED");
});

it("opens a commit on its own PR and a subsequent reference on Overview", () => {
  const { preview, thread, read } = setup(chats[0], [59, 56]);
  const resolve = (label: string) => preview.resolve(thread.sessionId, "ade", label);
  const hit = resolve("4334b9e")!;
  preview.reveal(hit.data, hit.commit?.hash);
  expect(read().pr.number).toBe(56);
  expect(read().state.display.commit).toBe("4334b9e");
  expect(read().state.reveal).toBe("Diff");
  preview.reveal(resolve("ade#56")!.data);
  expect(read().state.reveal).toBe("Overview");
  expect(resolve("carbonhq-labs/ade#59")?.data.pr.number).toBe(59);
  expect(resolve("#59")?.data.pr.number).toBe(59);
  expect(resolve("other#59")).toBeUndefined();
  expect(resolve("#7")).toBeUndefined();
  expect(resolve("ffffff0")).toBeUndefined();
});

function pendingDecision() {
  vi.useFakeTimers();
  const fixture = setup(chats[0], [59, 56]);
  fixture.marks[0].checksState = "RUNNING";
  const id = fixture.thread.sessionId;
  const pending = fixture.preview.waiting(id)!;
  const history = () => fixture.preview.history(id, "turn")!;
  return { ...fixture, id, pending, history };
}

it.each([
  ["Please review it first!", "Review first"],
  ["review first", "Review first"],
  ["Merge once checks pass", "Merge after CI"],
  ["merge it", "Merge after CI"],
  ["Hold", "Hold"],
  ["review first but don’t merge", "Hold"],
  ["don't merge after CI", "Hold"],
  ["merge it?", "Hold"],
  ["not sure yet", "Hold"],
])("records a typed answer once and respects the instruction %s", (text, decision) => {
  const { preview, pending, history, read } = pendingDecision();
  expect(preview.decide(pending, mergeAnswer(text), "turn", text)).toBe(true);
  expect(preview.decide(pending, "Review first", "turn")).toBe(false);
  vi.runAllTimers();
  expect(history()).toMatchObject({ decision, reply: text });
  expect(read().pr.state).toBe(decision === "Hold" ? "OPEN" : "MERGED");
});

it("reviews, fixes and merges the approved commit while another PR is selected", () => {
  const { preview, id, pending, history, read, team } = pendingDecision();
  preview.choose(id, 56);
  expect(preview.decide(pending, "Review first", "turn")).toBe(true);
  expect(preview.decide(pending, "Hold", "turn")).toBe(false);
  vi.advanceTimersToNextTimer();
  expect(history().updates.at(-1)?.text).toContain("two gaps");
  vi.advanceTimersToNextTimer();
  const head = pending.state.commits.at(-1)!.hash;
  const revision = preview.resolve(id, "ade", head)!;
  expect(revision.data.pr.number).toBe(59);
  expect(revision.commit?.paths).toEqual([handoff.tests]);
  expect(revision.data.repo.changes).toHaveLength(2);
  expect(read().repo.changes).toHaveLength(1);
  expect(pending.state.review).toContain(head);
  expect(preview.waiting(id)?.pr.state).toBe("OPEN");
  expect(history().updates.at(-1)?.text).toContain("awaiting CI");
  vi.runAllTimers();
  expect(preview.waiting(id)).toBeUndefined();
  expect(preview.read(id, 59)?.pr).toMatchObject({ state: "MERGED", checksState: "CLEAR" });
  expect(history().updates.at(-1)?.text).toContain("merged into `main` at " + head);
  expect(team.notify).toHaveBeenCalledTimes(1);
  expect(read().pr.number).toBe(56);
  expect(read().state.decision).toBeUndefined();
});

it("merges the tested commit after CI without requesting review", () => {
  const { preview, pending, read } = pendingDecision();
  preview.decide(pending, "Merge after CI");
  expect(read().pr.state).toBe("OPEN");
  vi.runAllTimers();
  expect(read().state.review).toBe("Not reviewed yet");
  expect(read().state.commits).toHaveLength(1);
  expect(read().pr).toMatchObject({ state: "MERGED", checksState: "CLEAR" });
});

it.each(["Hold", "Dismissed"] as const)("does not schedule a merge after %s", decision => {
  const { preview, pending, read, onMerged, thread } = pendingDecision();
  preview.decide(pending, decision);
  vi.runAllTimers();
  expect(read().state).toMatchObject({ decision, review: "Not reviewed yet" });
  expect(read().pr).toMatchObject({ state: "OPEN", checksState: "CLEAR" });
  expect(onMerged).not.toHaveBeenCalled();
  preview.change(thread, 59, "merge");
  expect(read().pr.state).toBe("MERGED");
  expect(onMerged).toHaveBeenCalledWith(59);
});

it.each(["close", "draft"] as const)("cancels a pending merge on %s even after reopening", action => {
  const { preview, pending, thread, read } = pendingDecision();
  preview.decide(pending, "Review first");
  vi.advanceTimersToNextTimer();
  preview.change(thread, 59, action);
  preview.change(thread, 59, action === "close" ? "reopen" : "ready");
  vi.runAllTimers();
  expect(read().pr.state).toBe("OPEN");
  expect(read().state.decision).toBeUndefined();
});

it("requires a new decision when the approved commit changes", () => {
  const { preview, pending, read } = pendingDecision();
  preview.decide(pending, "Review first");
  vi.advanceTimersToNextTimer();
  vi.advanceTimersToNextTimer();
  pending.state.commits.push({ hash: "012abcd", title: "Additional changes" });
  vi.runAllTimers();
  expect(read().pr.state).toBe("OPEN");
  expect(read().state.decision).toBeUndefined();
});

it("clears merge timers when the demo is disposed", () => {
  const { preview, pending, read } = pendingDecision();
  preview.decide(pending, "Merge after CI");
  preview.dispose();
  vi.runAllTimers();
  expect(read().pr.state).toBe("OPEN");
});

it("ignores stale answers after a PR is closed, drafted or finishes checks", () => {
  const { preview, thread, marks } = setup(chats[0], [59]);
  marks[0].checksState = "RUNNING";
  const pending = preview.waiting(thread.sessionId)!;
  preview.change(thread, 59, "close");
  expect(preview.decide(pending, "Hold")).toBe(false);
  preview.change(thread, 59, "reopen");
  preview.change(thread, 59, "draft");
  expect(preview.decide(pending, "Review first")).toBe(false);
  preview.change(thread, 59, "ready");
  marks[0].checksState = "CLEAR";
  expect(preview.decide(pending, "Merge after CI")).toBe(false);
  expect(pending.state.decision).toBeUndefined();
});

it.each([
  ["merge now", "Merge now", "MERGED"],
  ["2", "Merge now", "MERGED"],
  ["review first", "Review first", "MERGED"],
  ["hold", "Hold", "OPEN"],
  ["maybe merge it", "Hold", "OPEN"],
  ["don't merge", "Hold", "OPEN"],
  ["merge when checks pass", "Hold", "OPEN"],
] as const)("handles the Atom's ready PR answer %s", (text, decision, result) => {
  vi.useFakeTimers();
  const { preview, thread, read, onMerged } = setup();
  const answer = mergeAnswer(text, true);
  expect(answer).toBe(decision);
  expect(preview.decide(read(), answer, "approval", text)).toBe(true);
  expect(preview.decide(read(), "Merge now", "approval")).toBe(false);
  if (decision === "Review first") expect(read().pr.state).toBe("OPEN");
  vi.runAllTimers();
  expect(preview.history(thread.sessionId, "approval")).toMatchObject({ decision, reply: text });
  expect(read().pr.state).toBe(result);
  expect(onMerged).toHaveBeenCalledTimes(result === "MERGED" ? 1 : 0);
  if (decision === "Review first") expect(read().state.review).toContain("No issues found");
});

it("cancels an Atom review if the PR is closed and rejects stale answers", () => {
  vi.useFakeTimers();
  const { preview, thread, read, onMerged } = setup();
  const data = read();
  preview.decide(data, "Review first", "approval");
  preview.change(thread, 66, "close");
  expect(preview.decide(data, "Merge now", "approval")).toBe(false);
  vi.runAllTimers();
  expect(onMerged).not.toHaveBeenCalled();
});
