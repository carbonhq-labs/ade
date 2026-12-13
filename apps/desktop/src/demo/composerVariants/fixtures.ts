import { HARNESS_ORDER } from "@/lib/model";
import type { Attachment, Harness, Model, Project, SessionIndexItem, SlashCommand } from "@/types/events";

export const draftKey = "composer-preview";
const now = new Date().toISOString();
function project(path: string, icon = "folder", color = "gray"): Project {
  return {
    path, name: path.split("/").pop()!, space: null, icon, color,
    remote: null, folders: [], pinned: false, lastSelected: now,
  };
}
export const projects = [
  project("/demo/carbon", "command"),
  project("/demo/studio", "code", "blue"),
  project("/demo/website", "globe"),
  project("/demo/docs", "book"),
  project("/demo/mobile", "cube"),
  project("/demo/playground-app", "beaker"),
];
export const branches = ["main", "release", "design/composer"];
export const sessions: SessionIndexItem[] = ["Review the sidebar", "Polish keyboard navigation"].map((title, i) => ({
  sessionId: crypto.randomUUID(), title, harness: "claude_code", cwd: projects[0].path,
  projectPath: projects[0].path, branch: branches[i], worktreeName: null, worktreeRemoved: false,
  titleLocked: false, model: "opus", effort: "high", permissionMode: "auto", fast: false,
  status: "idle", forkFrom: null, threadId: null, issues: [], parentSessionId: null,
  created: now, modified: now, archived: false, pinned: false, hidden: false, aside: false, continueOff: false,
}));

function model(id: string, label: string, provider: string, supportsFast = false): Model {
  return {
    id, label, provider, supportsFast, arg: id, acceptsImages: true, secondary: false,
    efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "high",
  };
}
const claude = [model("opus", "Opus 5.5", "anthropic", true), model("sonnet", "Sonnet 5.5", "anthropic")];
const codex = [model("gpt-6.1-sol", "GPT-6.1 Sol", "openai", true), model("gpt-6", "GPT-6", "openai", true)];
export const models: Record<Harness, Model[]> = {
  claude_code: claude, codex, fx: [...claude, ...codex], pi: [...codex, ...claude],
  vibe: [model("devstral", "Devstral", "mistral")],
  grok: [model("grok-4.7", "Grok 4.7", "xai", true)],
};
export const commands: SlashCommand[] = [
  ["review", "Review the current changes"],
  ["compact", "Summarize this conversation"],
  ["plan", "Plan the implementation"],
  ["test", "Run the project tests"],
].map(([name, description]) => ({ name, description, aliases: [], argumentHint: "" }));
export const servers = [{ name: "figma", scope: "user" }, { name: "github", scope: "project" }];
const files = ["src/App.tsx", "src/App.css", "src/components/ChatInput.tsx", "DESIGN.md"];
const pages = ["Design review", "Release checklist"].map(title => ({
  id: crypto.randomUUID(), title, markdown: "", projectPaths: [], revision: 1,
}));
const repo = "carbonhq-labs/ade";
const issues = ["Compare composer layouts", "Improve keyboard navigation"].map((title, i) => ({
  id: String(28 + i), title, tracker: "github", identifier: repo + "#" + (28 + i),
  state: { kind: "started", name: "Open", color: "var(--accent-session)" },
  labels: [], priority: "none", team: repo, assignee: null,
}));

export function describeFiles(files: FileList): Attachment[] {
  return Array.from(files, file => ({
    path: file.name, name: file.name, mimeType: file.type, size: file.size,
    isImage: file.type.startsWith("image/"),
    preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
  }));
}

function chooseFiles(): Promise<string[]> {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  return new Promise(resolve => {
    input.oncancel = () => resolve([]);
    input.onchange = () => {
      const picked = describeFiles(input.files!);
      for (const file of picked) selected.set(file.path, file);
      resolve(picked.map(file => file.path));
    };
    input.click();
  });
}

const selected = new Map<string, Attachment>();
Object.assign(window, {
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    invoke: async (outer: string, payload: Record<string, unknown> = {}) => {
      const cmd = outer === "server_invoke" ? payload.cmd : outer;
      const args = outer === "server_invoke" ? payload.args as Record<string, unknown> : payload;
      const matches = (text: string, query: unknown) => text.toLowerCase().includes(String(query ?? "").toLowerCase());
      switch (cmd) {
        case "plugin:event|listen": return 1;
        case "agent_availability": return HARNESS_ORDER.map(harness => ({ harness, available: true }));
        case "plugin:dialog|open": return (args.options as { directory?: boolean }).directory ? "/demo/playground" : chooseFiles();
        case "read_attachments": return (args.paths as string[]).map(path => selected.get(path));
        case "add_project": return [...projects, project(String(args.path))];
        case "search_files": return files.filter(path => matches(path, args.query)).map(path => ({
          path, name: path.split("/").pop(), dir: path.slice(0, path.lastIndexOf("/") + 1),
        }));
        case "list_worktrees": return branches.slice(1).map(branch => ({ path: `${args.cwd}/.claude/worktrees/${branch}`, branch }));
        case "list_pages": return args.trashed ? [] : pages.filter(p => matches(p.title, args.query));
        case "read_page": return pages.find(p => p.id === args.id);
        case "github_repo": return repo;
        case "list_issues": return issues.filter(i => matches(i.identifier + " " + i.title, (args.query as { text: string }).text));
        default: return [];
      }
    },
  },
});
