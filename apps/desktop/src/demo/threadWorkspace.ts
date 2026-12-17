import { handoff, previewTests } from "./handoff";
import { emit } from "@tauri-apps/api/event";
import type { DirEntry, ChangedFile, Commit, FileVersions, Page, PrMark, PullRequest, SessionIndexItem } from "@/types/events";
import type { Chat } from "./threadChats";

type Args = Record<string, unknown>;

export function workspace(chat: Chat) {
  const files = new Map<string, string>([
    ["README.md", `# ${chat.title}\n\n${chat.turns[0].prompt}\n\n## Development\n\nRun \`pnpm install\` and \`pnpm dev\`.\n`],
    ["package.json", JSON.stringify({ name: chat.branch, private: true, scripts: { test: "vitest run", dev: "vite" } }, null, 2)],
  ]);
  const versions = new Map<string, FileVersions>();
  const changes: ChangedFile[] = [];
  const commands = new Map<string, string>();
  const turns = chat.turns.map(turn => {
    const paths = new Set<string>();
    for (const { type, input, output } of turn.steps) {
      const path = input.file_path;
      if (type === "shell") commands.set(input.command, output);
      if (type === "file_read" && !files.has(path)) files.set(path, output);
      if (type !== "file_edit") continue;
      const before = input.old_string;
      const after = input.new_string;
      const original = files.get(path) ?? before;
      const oldText = original.includes(before) ? original : original + "\n" + before;
      const newText = oldText.replace(before, after);
      files.set(path, newText);
      versions.set(path, { oldText: oldText.trimEnd() + "\n", newText: newText.trimEnd() + "\n", unreadable: null });
      const added = after.split("\n").filter(line => !before.split("\n").includes(line)).length;
      const removed = before.split("\n").filter(line => !after.split("\n").includes(line)).length;
      changes.push({ path, status: "modified", oldPath: null, added, removed, binary: false });
      paths.add(path);
    }
    return paths;
  });
  return { files, versions, changes, commands, turns };
}

export type Workspace = ReturnType<typeof workspace>;

export function withPreviewTests(repo: Workspace): Workspace {
  const path = handoff.tests;
  const added = previewTests.trimEnd().split("\n").length;
  return {
    ...repo,
    files: new Map(repo.files).set(path, previewTests),
    versions: new Map(repo.versions).set(path, { oldText: null, newText: previewTests, unreadable: null }),
    changes: [...repo.changes, { path, status: "added", oldPath: null, added, removed: 0, binary: false }],
  };
}

export function checkNames(number: number) {
  if (number === 66) return [];
  return number === handoff.number ? handoff.checks : ["TypeScript", "Unit tests", "Desktop build"];
}

const pullTitles: Record<number, string> = {
  52: "Run private previews in Cloud",
  56: "Keep private previews visible to the owner only",
  [handoff.number]: handoff.pullTitle,
  66: "List cli and cloud in the AGENTS.md repo layout",
};

export function branchPulls(item: SessionIndexItem, marks: PrMark[], branch = item.branch) {
  return marks.filter(m => m.headRefName === branch).map(mark => ({
    ...mark, title: pullTitles[mark.number] ?? item.title,
  }));
}

function totals(files: ChangedFile[]) {
  return {
    added: files.reduce((n, file) => n + file.added, 0),
    removed: files.reduce((n, file) => n + file.removed, 0),
  };
}

export function workspacePulls(item: SessionIndexItem, marks: PrMark[], changes: ChangedFile[], branch = item.branch) {
  const { added: additions, removed: deletions } = totals(changes);
  return branchPulls(item, marks, branch).map(pr => ({ ...pr, author: pr.number === 66 ? "matthieu-pm" : "alex", additions, deletions }));
}

export function repoCommand(cmd: string, args: Args, item: SessionIndexItem, repo: Workspace, marks: PrMark[]) {
  const { files, versions, changes, turns } = repo;
  const branch = item.branch ?? "main";
  const commit: Commit = { sha: item.sessionId.replaceAll("-", "").split("").reverse().join("").padEnd(40, "f"), parent: "0".repeat(40),
    subject: item.title, body: "", author: "Alex", authorEmail: "alex@example.test", authoredAt: item.modified };
  const base = String(args.baseline);
  const paths = base.includes("/turn/") ? turns[Number(base.split("/").at(-1))] : null;
  const changed = paths ? changes.filter(f => paths.has(f.path)) : changes;

  switch (cmd) {
    case "work_status":
      return { dirty: changes.length, branch, upstream: "origin/" + branch, ahead: 0, defaultBranch: "main", aheadOfBase: 1 };
    case "head_tree": return commit.sha;
    case "changes_since": return { base, head: args.head ?? branch + "/working", files: changed, ...totals(changed) };
    case "file_change": return versions.get(String(args.path));
    case "log_branch_commits":
    case "log_commits": return args.skip ? [] : [commit];
    case "list_dir": {
      const prefix = args.dir ? args.dir + "/" : "";
      const entries = new Map<string, DirEntry>();
      for (const path of files.keys()) {
        if (!path.startsWith(prefix)) continue;
        const name = path.slice(prefix.length).split("/")[0];
        entries.set(name, { name, path: prefix + name, isDir: path !== prefix + name, ignored: false });
      }
      return [...entries.values()].sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
    }
    case "search_files":
      return [...files.keys()].filter(p => p.toLowerCase().includes(String(args.query ?? "").toLowerCase()))
        .map(path => ({ path, name: path.split("/").at(-1), dir: path.slice(0, Math.max(0, path.lastIndexOf("/"))) }));
    case "read_doc": return files.get(String(args.path).slice(item.cwd.length + 1)) ?? "";
    case "save_doc": {
      const path = String(args.path).slice(item.cwd.length + 1);
      if (args.expect !== null && files.get(path) !== args.expect) return "stale";
      files.set(path, String(args.text));
      return "saved";
    }
    case "read_file": {
      const path = String(args.path).slice(item.cwd.length + 1);
      return { kind: "text", text: files.get(path) ?? "" };
    }
    case "prs_for_branch":
      return workspacePulls(item, marks, changes, String(args.branch)).map((m): PullRequest => {
        const url = `https://github.example.test/${item.projectPath.split("/").at(-1)}/pull/${m.number}`;
        return {
          ...m,
          url, baseRefName: "main", headRefExists: true, isCrossRepository: false,
          mergeable: "MERGEABLE", mergeStateStatus: m.checksState === "RUNNING" ? "BLOCKED" : "CLEAN",
          reviewDecision: m.number === handoff.number ? null : "APPROVED", changedFiles: changes.length, updatedAt: item.modified,
          checks: checkNames(m.number).map(name => ({
            name, workflow: "CI", state: name === "Desktop build" && m.checksState === "RUNNING" ? "pending" : "success",
            url: null, avatar: null,
          })),
          comments: m.number === handoff.number ? [] : [{ author: "sam", avatar: null, kind: "approved", body: "Reviewed the latest changes. Looks good to me.",
            createdAt: item.modified, url, path: null, resolved: true, replies: [] }],
        };
      });
  }
}

const pages = new Map<string, Page[]>();

export function documentCommand(cmd: string, args: Args) {
  const id = String(args.id ?? (cmd.startsWith("create_") ? crypto.randomUUID() : ""));
  const history = pages.get(id) ?? [];
  const page = history.at(-1);
  const now = new Date().toISOString();
  switch (cmd) {
    case "create_page":
    case "create_slide_deck":
    case "update_page": {
      const next: Page = {
        id, title: String(args.title ?? page?.title), markdown: String(args.markdown ?? page?.markdown),
        format: cmd === "create_slide_deck" ? "opf" : page?.format,
        projectPaths: (args.projectPaths as string[] | undefined) ?? page?.projectPaths ?? [],
        revision: history.length + 1, created: page?.created ?? now, modified: now,
        trashed: false, favorite: Boolean(args.favorite ?? page?.favorite),
      };
      pages.set(id, [...history, next]);
      void emit("pages_changed", { id });
      return next;
    }
    case "page_sync_status": return { page, link: null, status: "unlinked", error: null, conflict: null };
    case "restore_page_version": {
      const saved = history[Number(args.version) - 1];
      return documentCommand("update_page", { ...saved, id });
    }
    case "read_page": return page;
    case "read_page_version": return history[Number(args.version) - 1];
    case "page_history": return [...history].reverse().map(p => ({ ...p, excerpt: p.markdown.slice(0, 180) }));
    case "page_backlinks": return [];
    case "list_pages": return [...pages.values()].map(versions => versions.at(-1)!)
      .filter(p => p.trashed === !!args.trashed && p.title.toLowerCase().includes(String(args.query ?? "").toLowerCase()))
      .map(p => ({ ...p, excerpt: p.markdown.slice(0, 180) }));
  }
}
