import { basename } from "@/lib/format";
import { branchChanged, repoChanged } from "@/lib/prSync";
import type { PrMark, SessionIndexItem as Thread } from "@/types/events";
import type { Team } from "./threadTeam";
import { handoff } from "./handoff";
import { withPreviewTests, workspacePulls, type Workspace } from "./threadWorkspace";

export type Pull = ReturnType<typeof workspacePulls>[number];
const layoutReview = "The workspace count matches the updated directory list. No issues found.";
export const defaultReviewDepth = "Medium";
export type MergeDecision = "Review first" | "Merge now" | "Merge after CI" | "Hold" | "Dismissed";
type MergeUpdate = { text: string; ts: string; summary?: string };
type MergeHistory = { name: string; decision: MergeDecision; reply?: string; updates: MergeUpdate[] };
export type Activity = { kind: "commit" | "opened" | "merged" | "comment" | "review" | "update"; text: string; age: string };

export function mergeAnswer(text: string, ready = false): MergeDecision {
  const answer = text.toLowerCase().trim().replace(/\s+/g, " ")
    .replace(/^please[, ]+/, "").replace(/[.! ]+$/, "").replace(/[, ]+please$/, "");
  const review = /^(?:get (?:an? )?)?(?:independent )?review(?: it| the pr)? (?:first|before merging|then merge|and merge)$/;
  const merge = /^merge(?: it| the pr)?(?: (?:after|once|when) (?:all |the )?(?:ci|checks|tests)(?: (?:passes|pass|is green|are green))?)?$/;
  if (answer === "1" || review.test(answer)) return "Review first";
  if (ready) return answer === "2" || /^merge(?: it| the pr)?(?: now)?$/.test(answer) ? "Merge now" : "Hold";
  if (answer === "2" || merge.test(answer)) return "Merge after CI";
  return "Hold";
}

export function changeDisplay() {
  return {
    split: false, blue: false, wrap: false, summaryOpen: true, commit: "all",
    collapsed: new Set<string>(), reviewed: new Set<string>(), sections: new Set<string>(), source: new Set<string>(),
  };
}

export type Display = ReturnType<typeof changeDisplay>;

export function toggleReview(display: Display, path: string, section: boolean) {
  const set = section ? display.sections : display.reviewed;
  if (set.has(path)) {
    set.delete(path);
    display.collapsed.delete(path);
  } else {
    set.add(path);
    display.collapsed.add(path);
  }
}

const hashes: Record<number, string> = {
  48: "aa72c49", 49: "4d62c3f", 52: "e0f54ba", 56: "4334b9e", [handoff.number]: handoff.head,
};

function initialState(pr: Pull) {
  const docs = pr.number === 66;
  const age = docs ? "10h ago" : pr.number === handoff.number ? "2m ago" : "42m ago";
  const commits: { hash: string; title: string; paths?: string[] }[] = docs ? [
    { hash: "1ea9d66", title: "List cli, cloud and island in the AGENTS.md repo layout" },
    { hash: "9ffacb6", title: "Drop the Island from the repo layout" },
  ] : [{ hash: hashes[pr.number], title: pr.title }];
  const commit = (i: number): Activity => ({
    kind: "commit", text: pr.author + " committed " + commits[i].hash + " " + commits[i].title, age: i ? "9h ago" : age,
  });
  const activity: Activity[] = [
    commit(0),
    { kind: "opened", text: "Opened by " + pr.author, age },
  ];
  if (docs) activity.push(commit(1));
  else if (pr.number !== handoff.number) activity.push({ kind: "comment", text: "sam approved the latest changes. Looks good to me.", age: "31m ago" });
  if (pr.state === "MERGED") activity.push({ kind: "merged", text: "Merged", age: "28m ago" });
  return {
    decision: undefined as MergeDecision | undefined,
    revision: undefined as Workspace | undefined,
    display: changeDisplay(), reveal: undefined as "Overview" | "Diff" | undefined, linked: [] as string[], closed: false,
    activity, commits, age, reviewers: [] as string[], labels: [] as string[],
    review: "Not reviewed yet", level: defaultReviewDepth, comment: "", attachments: [] as string[],
  };
}

export type PullState = ReturnType<typeof initialState>;

export function pullPreview(team: Pick<Team, "byId" | "notify" | "refresh">, marks: PrMark[], workspaces: Map<string, Workspace>,
  onMerged?: (number: number) => void) {
  const selected = new Map<string, number>();
  const states = new Map<number, PullState>();
  const histories = new Map<string, MergeHistory>();
  const merges = new Map<number, ReturnType<typeof setTimeout>>();
  const reviews = new Map<number, ReturnType<typeof setTimeout>>();

  function choose(id: string, number: number) {
    selected.set(id, number);
    team.refresh();
  }
  function read(id: string, number?: number) {
    const thread = team.byId(id);
    const repo = thread && workspaces.get(thread.cwd);
    if (!thread || !repo) return;
    const pulls = workspacePulls(thread, marks, repo.changes);
    const pr = number === undefined ? pulls.find(p => p.number === selected.get(id)) ?? pulls[0]
      : pulls.find(p => p.number === number);
    if (!pr) return;
    if (!states.has(pr.number)) states.set(pr.number, initialState(pr));
    const state = states.get(pr.number)!;
    if (state.revision) {
      pr.additions = state.revision.changes.reduce((total, file) => total + file.added, 0);
    }
    return { thread, repo: state.revision ?? repo, pulls, pr, state };
  }
  function resolve(id: string, repo: string, label?: string, url?: URL | null) {
    const github = url?.hostname === "github.com" && url.pathname.match(/^\/carbonhq-labs\/([^/]+)\/(pull|commit)\/(\w+)\/?$/);
    if (github && github[1] === repo) label = (github[2] === "pull" ? "#" : "") + github[3];
    if (!label) return;
    const [prefix, number] = label.split("#");
    if (number) {
      if (prefix && prefix !== repo && prefix !== "carbonhq-labs/" + repo) return;
      const data = read(id, Number(number));
      return data && { data, commit: undefined };
    }
    for (const pr of read(id)?.pulls ?? []) {
      const data = read(id, pr.number);
      const commit = data?.state.commits.find(c => c.hash === label.toLowerCase());
      if (data && commit) return { data, commit };
    }
  }
  function reveal(data: Details, hash?: string) {
    data.state.reveal = hash ? "Diff" : "Overview";
    if (hash) data.state.display.commit = hash;
    choose(data.thread.sessionId, data.pr.number);
  }
  function record(state: PullState, kind: Activity["kind"], text: string) {
    state.activity.push({ kind, text, age: "now" });
    team.refresh();
  }
  function review({ pr, state, thread }: Details) {
    if (state.closed || pr.state === "MERGED" || reviews.has(pr.number)) return;
    const level = state.level.toLowerCase();
    state.review = "Reviewing changes…";
    reviews.set(pr.number, setTimeout(() => {
      reviews.delete(pr.number);
      state.review = pr.number === 66 ? layoutReview :
        "Reviewed the branch changes. No blocking issues found.";
      record(state, "review", "Carbon reviewed the changes at " + level + " depth. " + state.review);
      team.notify(thread, "Review complete", "ready");
    }, 2400));
    team.refresh();
  }
  function waiting(id: string) {
    const thread = team.byId(id);
    const mark = thread && marks.find(m => m.headRefName === thread.branch && m.state === "OPEN" &&
      !m.isDraft && m.checksState === "RUNNING" && !states.get(m.number)?.closed);
    return mark && read(id, mark.number);
  }
  function history(id: string, turnKey: string) {
    return histories.get(id + "/" + turnKey);
  }
  function decide(data: Details, decision: MergeDecision, turnKey = "", reply?: string) {
    const { thread, state, pr } = data;
    const { number } = pr;
    const id = thread.sessionId;
    const mark = marks.find(m => m.number === number);
    const ready = number === 66 && pr.checksState === "CLEAR";
    const available = () => ready
      ? mark?.state === "OPEN" && !mark.isDraft && !state.closed && mark.checksState === "CLEAR" && mark.headRefName === thread.branch
      : waiting(id)?.pr.number === number;
    if (!mark || state.decision || !available()) return false;
    if ((decision === "Merge now" && !ready) || (decision === "Merge after CI" && ready)) return false;
    state.decision = decision;
    const name = basename(thread.projectPath) + "#" + number;
    const key = id + "/" + turnKey;
    let updates: MergeUpdate[] = [];
    histories.set(key, { name, decision, reply, updates });
    function message(text: string, summary?: string) {
      updates = [...updates, { text, summary, ts: new Date().toISOString() }];
      histories.set(key, { name, decision, reply, updates });
      team.refresh();
    }
    record(state, "update", decision === "Dismissed" ? "Dismissed the merge question" : "Merge decision · " + decision);
    const autoMerge = decision === "Merge after CI" || decision === "Merge now" || decision === "Review first";
    const reviewing = decision === "Review first";
    let head = state.commits.at(-1)!.hash;
    function later(ms: number, next: () => void) {
      merges.set(number, setTimeout(() => {
        merges.delete(number);
        if (!available() || state.decision !== decision) return;
        if (state.commits.at(-1)?.hash !== head) {
          if (!autoMerge) return;
          state.decision = undefined;
          record(state, "update", "Cancelled automatic merge after a new commit");
          message(`The latest commit on ${name} changed. I’ve paused the merge so the new commit can be checked.`);
          return;
        }
        next();
      }, ms));
    }
    if (ready) {
      if (decision === "Hold") message(`I’ll leave ${name} open. You can merge it from the PR panel when you’re ready.`);
      if (!autoMerge) return true;
      const merge = () => {
        change(thread, number, "merge");
        message(`${reviewing ? "The review passed. " : ""}I merged ${name} into \`main\`. The repo layout now lists \`apps/cli\` and \`apps/cloud\`.`);
      };
      if (reviewing) {
        message(`I’ll check the repo layout against the apps directory before merging ${name}.`);
        later(2400, () => {
          state.review = layoutReview;
          record(state, "review", state.review);
          merge();
        });
      } else merge();
      return true;
    }
    const waitForChecks = () => {
      later(6500, () => {
        mark.checksState = "CLEAR";
        record(state, "update", "All 3 checks passed on " + head);
        if (!autoMerge) {
          branchChanged.emit({ repo: thread.projectPath, branch: mark.headRefName });
          repoChanged.emit({ sessionId: id, pullRequest: true });
          if (decision === "Hold") message(`All three checks passed on ${head}. ${name} is still open. You can merge it from the PR panel when you’re ready.`);
          return;
        }
        change(thread, number, "merge");
        const issue = thread.issues?.[0]?.identifier.split("/").at(-1);
        message(`${name} merged into \`main\` at ${head}. All three GitHub checks passed on the ${reviewing ? "reviewed" : "tested"} commit.${issue ? " " + issue + " closed automatically." : ""}\n\nI verified the change on \`main\`. Sam could only see the shared preview and lost access when I revoked the invitation. Production is still off.`,
          `CI green on ${name} at ${head}, worked for 5m 50s`);
      });
    };
    if (!reviewing) {
      if (decision === "Hold") message(`I’ll leave ${name} open and let you know when the desktop build finishes.`);
      if (autoMerge) message(`I’ll wait for all three GitHub checks on ${name} and merge ${head} if they pass.`);
      waitForChecks();
      return true;
    }

    message(`I’ll have an independent reviewer check the pushed commit, fix any confirmed defects, and merge ${name} only after review and CI pass.`);
    record(state, "update", "Requested an independent review of " + head);
    const revision = handoff.revision;
    later(2700, () => {
      if (head === revision) {
        record(state, "review", "Approved " + head);
        message(`The reviewer confirmed the fixes on ${head}. I’ll merge ${name} when CI passes.`, "Subagent 3 finished, worked for 1m 1s");
        waitForChecks();
        return;
      }
      const findings = "The reviewer found two gaps in the tests. We checked the shared preview, but never tried opening a different one or sending a queued reply after revocation.";
      record(state, "review", findings);
      message(findings + " I’ll cover both cases and have the reviewer check the new commit.", "Subagent 3 finished, worked for 1m 1s");
      later(3300, () => {
        head = revision;
        const title = "Test preview isolation and queued replies after revocation";
        state.commits[0].paths = data.repo.changes.map(file => file.path);
        state.revision = withPreviewTests(data.repo);
        state.commits.push({ hash: head, title, paths: [handoff.tests] });
        record(state, "commit", pr.author + " committed " + head + " " + title);
        state.review = "Independent review approved " + head + ". Both regression tests passed.";
        record(state, "review", state.review);
        message(`${name} is awaiting CI. The independent reviewer approved ${head} after both fixes. All local tests passed, including the two new regression cases. I’ll merge the reviewed commit once all three GitHub checks pass.`,
          "Subagent 3 approved both tests, worked for 3m 33s");
        waitForChecks();
      });
    });
    return true;
  }
  function change(thread: Thread, number: number, action: "draft" | "ready" | "merge" | "close" | "reopen") {
    const mark = marks.find(m => m.number === number && m.headRefName === thread.branch);
    const state = states.get(number);
    if (!mark || !state || mark.state === "MERGED") return;
    if (action === "merge" && (mark.isDraft || mark.checksState !== "CLEAR" || state.closed)) return;
    if ((action === "close" || action === "draft" || action === "merge") && merges.has(number)) {
      clearTimeout(merges.get(number));
      merges.delete(number);
      if (state.decision === "Review first" || state.decision === "Merge after CI") {
        record(state, "update", "Cancelled automatic merge");
      }
      state.decision = undefined;
    }
    if (action === "close" || action === "reopen") {
      state.closed = action === "close";
      record(state, "update", state.closed ? "Closed pull request" : "Reopened pull request");
      return;
    }
    if (state.closed) return;
    if (action === "merge") {
      mark.state = "MERGED";
      onMerged?.(number);
      team.notify(thread, "Merged #" + number, "ready");
    } else mark.isDraft = action === "draft";
    record(state, action === "merge" ? "merged" : "update",
      action === "merge" ? "Merged into main" : mark.isDraft ? "Converted to draft" : "Marked ready for review");
    branchChanged.emit({ repo: thread.projectPath, branch: mark.headRefName });
    repoChanged.emit({ sessionId: thread.sessionId, pullRequest: true });
  }
  function dispose() {
    reviews.forEach(clearTimeout);
    merges.forEach(clearTimeout);
  }
  return { read, choose, resolve, reveal, record, review, waiting, decide, history, change, closed: (number: number) => !!states.get(number)?.closed, dispose };
}

export type PullPreview = ReturnType<typeof pullPreview>;
export type Details = NonNullable<ReturnType<PullPreview["read"]>>;
