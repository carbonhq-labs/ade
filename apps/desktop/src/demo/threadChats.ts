import { referenceMarkdown } from "@/lib/board/context";
import { canvasPath } from "@/lib/canvasFile";
import { handoff, previewAccess, sharedAccess } from "./handoff";
import { receipt, turnReceipt } from "./composerSpend";
import { layoutMarkdown } from "./pullLayout";
import type { AgentEvent, AgentEventPayload, MessageSender, SessionIndexItem, ToolType, Usage } from "@/types/events";

export const canvas = { project: "/demo/forge", folder: "", name: "Welcome", archived: false };
export const welcomeUrl = "http://localhost:5173/welcome";
export const welcomeFrame = "/demo/forge/welcome.svg";

const welcomeCanvas = referenceMarkdown({ kind: "canvas", id: canvasPath(canvas), title: "Welcome canvas" });

type Step = { name: string; type: ToolType; input: Record<string, string>; output: string; openedPull?: number; archive?: boolean };
const review = (description: string, output: string): Step =>
  ({ name: "Task", type: "subagent_spawn", input: { description, subagent_type: "Explore", prompt: description }, output });
const read = (file: string, output: string): Step =>
  ({ name: "Read", type: "file_read", input: { file_path: file }, output });
const edit = (file: string, before: string, after: string): Step =>
  ({ name: "Edit", type: "file_edit", input: { file_path: file, old_string: before, new_string: after }, output: "Updated " + file });
const run = (command: string, output: string): Step =>
  ({ name: "Bash", type: "shell", input: { command }, output });

const openPull = (number: number): Step =>
  ({ ...run("gh pr create", "Opened pull request #" + number), openedPull: number });

type Turn = { prompt: string; steps: Step[]; reply: string; usage?: Usage };
export type Chat = {
  title: string;
  branch: string;
  turns: Turn[];
  working?: { checklist: string[]; command: string; finish: string };
};

export const reportChats: Chat[] = [
  {
    title: "Demo: map the Carbon repo layout", branch: "demo/repo-map",
    turns: [{
      prompt: "Map the Carbon repository. List the apps, entry points and the first files a new contributor should read. Report back without editing anything.",
      steps: [run("ls apps", "cli  cloud  desktop  docs  ios  island  web"), read("AGENTS.md", "## Repo layout")],
      reply: "## Repo map\n\nStart with `AGENTS.md`, then `DESIGN.md` and `SERVE-PLAN.md`. Most of the code is in `apps/desktop`. The React entry point is `src/main.tsx` and the native app starts in `src-tauri/src/main.rs`.\n\nThe web, docs and iOS apps are smaller. The repo guide is missing three directories. `cli` is the command-line client, `cloud` runs workspaces and `island` is the Mac status window.",
    }],
  },
  {
    title: "Demo: survey TODOs in the Carbon codebase", branch: "demo/todo-survey",
    turns: [{
      prompt: "Count TODO and FIXME comments in tracked source files. Skip generated code and dependencies. Report the five most useful fixes, if any. Leave the checkout untouched.",
      steps: [run('git grep -nE "TODO|FIXME" -- apps', "No matching comments")],
      reply: "## TODO survey\n\nI found **0 TODOs** and **0 FIXMEs** across the seven apps. There’s nothing to rank. The project tracks outstanding work in GitHub issues.",
    }],
  },
];

export const layoutChat: Chat = {
  title: "Add cli, cloud and island to AGENTS.md repo layout",
  branch: "docs/agents-repo-layout",
  turns: [{
    prompt: "Matthieu approved this change. Fix the drift in the root AGENTS.md “Repo layout” section of carbonhq-labs/ade.\n\nThe apps directory has seven apps, but the section only lists four. Check the workspace manifest before changing the intro.\n\n• Read apps/cli, apps/cloud and apps/island and describe each in one line.\n• Update the directory list and the intro. Keep the existing style.\n• Check whether CLAUDE.md is a copy. Leave unrelated sections alone.\n• Run git diff --check and open a ready PR. Report anything else you notice and wait for approval before merging.",
    steps: [
      read("CLAUDE.md", layoutMarkdown("base")),
      edit("CLAUDE.md", layoutMarkdown("base"), layoutMarkdown("final")),
      run("git diff --check", ""),
      openPull(66),
    ],
    reply: "I added `cli` and `cloud` to the repo layout and left out `island` because it’s being removed. `AGENTS.md` links to `CLAUDE.md`, so only one file changed. The diff check passed and I opened ade#66 with the final edit in 9ffacb6.",
  }],
};

export const handoffUsage = receipt("gpt-5.6-luna", 512, 0, 0, 179, 0);
export const handoffResult = `Sam could open the [Forge preview](${handoff.url}) and leave a comment. When I revoked access, the same link stopped working. The owner could still open it.\n\nAll **161 Cloud tests passed** on ${handoff.head}. The desktop build for ade#59 is still running. I recommend an independent review before merging.`;

export const chats: Chat[] = [
  {
    title: handoff.title, branch: handoff.branch,
    turns: [
      {
        usage: receipt("opus", 4_000, 2_400_000, 44_000, 52_000, 1.27),
        prompt: "Can I share a private preview with Sam without giving him access to the whole workspace?",
        steps: [
          read(handoff.source, previewAccess),
          review("Check how preview access works", "Only the owner can open a private preview. Workspace membership also grants access to other projects."),
          run("gh issue view 58", handoff.description),
        ],
        reply: "Right now, Sam would need workspace access. For ade#58, I can make the invitation specific to one preview. He’ll be able to view it and reply, and you can revoke access whenever you like.",
      },
      {
        usage: receipt("gpt-6.3-astra", 17_488, 1_275_278_691, 22_156_000, 2_547_821, 1111.42),
        prompt: "Build that. Use the new Forge welcome screen as the example and open a PR. Keep production off.",
        steps: [
          read(handoff.source, previewAccess),
          edit(handoff.source, previewAccess, sharedAccess),
          run("pnpm test preview", "12 preview tests passed"),
          { ...run("gh pr create", "Opened ade#59"), archive: true },
        ],
        reply: `I opened ade#59. The invitation covers one preview and leaves the rest of the workspace private. Production is still off.\n\nI used the ${welcomeCanvas} for the [Forge preview](${handoff.url}). You can switch between the owner and Sam to try it.`,
      },
      {
        usage: handoffUsage,
        prompt: handoff.prompt,
        steps: [
          run("pnpm test cloud", "161 Cloud tests passed"),
          run("pnpm test handoff", "Sam replied. Access denied after revocation. Owner access preserved."),
          { ...run("gh pr checks 59", "TypeScript  pass\nCloud tests  pass\nDesktop build  pending"), openedPull: handoff.number },
        ],
        reply: handoffResult,
      },
    ],
  },
  {
    title: "Review the desktop release", branch: "desktop-release-notes",
    turns: [
      {
        prompt: "Can you check the download page against the desktop release before we publish it?",
        steps: [
          { name: "WebFetch", type: "web", input: { url: "https://preview.example/download" }, output: "Download for Mac · Join the waitlist" },
          { name: "mcp__github__get_latest_release", type: "mcp", input: { repo: "desktop" },
            output: "Stable release • Mac (Apple silicon), Mac (Intel), Windows (x64)" },
          read("src/app/download/page.tsx", 'const channel = "stable"'),
          run("pnpm test download", "8 tests passed"),
        ],
        reply: "Both Mac downloads point to the stable release. The **Windows** button still says “Join the waitlist” even though the installer is available.\n\nThe link resolves correctly. Only the label needs changing.",
      },
      {
        prompt: "Fix the button and give me a quick release checklist.",
        steps: [
          edit("src/app/download/page.tsx", "Join the waitlist", "Download for Windows"),
          run("pnpm test download", "9 tests passed, including Windows button text"),
        ],
        reply: "The Windows button now says **Download for Windows**. All nine download tests pass.\n\nBefore publishing\n\n1. Open the preview on Windows and check the installer filename.\n2. Download the Intel and Apple silicon builds on a Mac.\n3. Publish the page once the signed builds are available.",
      },
    ],
  },
  {
    title: "Update the welcome screen", branch: "welcome-first-project",
    turns: [
      {
        prompt: "The welcome screen feels busy. Give first-time users one obvious way to start, and keep recent projects for returning users.",
        steps: [
          run("carbon canvas create --canvas Welcome", "Welcome.canvas.json"),
          run("carbon canvas inspect --canvas Welcome", "1 frame · 1440 × 900"),
          read("src/Welcome.tsx", "<WelcomeHero />\n<QuickActions />\n<RecentProjects />"),
          edit("src/Welcome.tsx", "<QuickActions />", "<OpenProjectButton />"),
          run("pnpm test Welcome", "6 tests passed"),
          run(`carbon browser open ${welcomeUrl}`, "Forge · Welcome"),
          run("carbon browser snapshot -i", 'button "Open a project"'),
        ],
        reply: "The welcome screen now leads with **Open a project**. Recent projects appear below it once you’ve opened one. I removed the empty section and the extra shortcuts from the first visit.",
      },
      {
        prompt: "What happens if someone moves a project on disk?",
        steps: [
          edit("src/RecentProjects.tsx", "open(project.path)", "openOrLocate(project)"),
          run("pnpm test RecentProjects", "4 tests passed"),
          openPull(49),
        ],
        reply: "A missing project stays in the list with a **Locate folder** action. Picking its new location updates the saved path and opens the project. Canceling leaves the entry untouched.\n\nI tested moving, reconnecting, and canceling. Compare the " + welcomeCanvas + " with the [browser tab](" + welcomeUrl + "). The change is in forge#49.",
      },
    ],
  },
  {
    title: "Fix keyboard navigation", branch: "sidebar-keyboard-focus",
    turns: [
      {
        prompt: "When I press Escape in a thread menu, the next arrow key sometimes jumps back to the first thread. Can you reproduce it?",
        steps: [
          { name: "Grep", type: "search", input: { pattern: "onCloseAutoFocus" }, output: "src/components/Sidebar.tsx" },
          read("src/components/Sidebar.tsx", "<ContextMenuTrigger asChild>{children}</ContextMenuTrigger>"),
          run("pnpm test sidebar-focus", "Reproduced after closing the menu with Escape"),
        ],
        reply: "I reproduced it on the fourth thread. Closing the menu returns focus to the sidebar container, so the next arrow press starts at the top.",
      },
      {
        prompt: "Keep focus on the same thread. Please cover collapsed projects too.",
        steps: [
          edit("src/components/Sidebar.tsx", "sidebar.focus()", "trigger.current?.focus()"),
          run("pnpm test sidebar-focus", "5 tests passed"),
        ],
        reply: "Escape now returns focus to the thread that opened the menu. I’m checking what happens when its project collapses while the menu is open.",
      },
    ],
    working: {
      checklist: ["Reproduce the focus jump", "Restore focus to the thread", "Test navigation in collapsed projects"],
      command: "pnpm test sidebar-navigation",
      finish: "The collapsed-project tests pass. Focus moves to the project heading if the original thread is hidden.",
    },
  },
  {
    title: "Test the Cloud workspace", branch: "cloud-resume",
    turns: [
      {
        prompt: "Test the Cloud workspace with a running task. I want to know what survives a reconnect.",
        steps: [
          { name: "Inspect workspace", type: "other", input: { workspace: "Preview" }, output: "Running • connection restored" },
          run("pnpm test cloud-reconnect", "Connection restored, task resumed, one pending draft"),
          read("src/cloud/reconnect.ts", "restoreSession(lastSessionId)"),
        ],
        reply: "The task kept running while the browser was offline. On reconnect, the transcript caught up once and the draft stayed in the composer.\n\n| Scenario | Result |\n| --- | --- |\n| Brief network drop | Resumed in 2 s |\n| Reload during a turn | No duplicate messages |\n| Reopen workspace | Draft restored |",
      },
      {
        prompt: "And if I stop the machine myself?",
        steps: [
          edit("src/cloud/reconnect.test.ts", "await stopMachine()", "await stopMachine()\nawait reconnect()\nexpect(requests).toHaveLength(0)"),
          run("pnpm test cloud-stop", "3 passed, 0 requests sent after stop"),
          openPull(48),
        ],
        reply: "A manual stop leaves the machine stopped. You can still read the conversation, and **Resume machine** brings the composer back. The regression test in carbon-web#48 merged into `main` at aa72c49.",
      },
    ],
  },
  {
    title: "Polish the activity chart", branch: "activity-local-time",
    turns: [
      {
        prompt: "The weekly activity chart puts late-night sessions on the following day. Can you fix that and make quiet days easier to read?",
        steps: [
          read("src/activity/buckets.ts", "const day = date.toISOString().slice(0, 10)"),
          edit("src/activity/buckets.ts", "date.toISOString().slice(0, 10)", "localDayKey(date)"),
          run("pnpm test activity", "12 tests passed, including the daylight saving boundary"),
        ],
        reply: "The chart was grouping sessions by UTC. It now uses the local calendar day, so a session at **11:45 PM on Sunday** stays on Sunday.\n\nI also gave empty days a faint baseline. A day with one session gets a short bar you can still distinguish from zero.",
      },
      {
        prompt: "What does the tooltip say on an empty day?",
        steps: [edit("src/activity/Tooltip.tsx", "No data", "No sessions")],
        reply: "It reads **Tuesday, Dec 15 · No sessions**. The date stays visible as you move across the week, and the tooltip uses the same wording for keyboard focus.",
      },
    ],
  },
  {
    title: "Improve the project picker", branch: "project-picker-paths",
    turns: [
      {
        prompt: "I have two checkouts named ade. Make it easier to pick the right one without showing long paths everywhere.",
        steps: [
          read("src/components/ProjectSelector.tsx", "<span>{project.name}</span>"),
          edit("src/components/ProjectSelector.tsx", "{project.name}", "{projectLabel(project, siblings)}"),
          run("pnpm test projectLabel", "8 tests passed"),
        ],
        reply: "Only duplicate names get a path hint. The picker shows the shortest part of the path that distinguishes the two checkouts.\n\n- **ade** · `~/Projects`\n- **ade** · `~/Archive`\n- **forge**",
      },
      {
        prompt: "Can I search for Archive directly?",
        steps: [
          edit("src/lib/projectSearch.ts", "matches(name, query)", "matches(name, query) || matches(path, query)"),
          run("pnpm test projectSearch", "7 tests passed"),
        ],
        reply: "Yes. Typing `archive` finds the second checkout. An exact project name still ranks above a match in a parent folder.",
      },
    ],
  },
  {
    title: "Check light mode colors", branch: "light-mode-contrast",
    turns: [
      {
        prompt: "Check the pricing page in light mode. The fine print below each plan looks washed out.",
        steps: [
          { name: "Task", type: "subagent_spawn", input: { description: "Check pricing page contrast",
            subagent_type: "Explore", prompt: "Compare each plan description against its background." },
            output: "The plan descriptions share the placeholder color. Headings and prices have higher contrast." },
          read("src/styles/colors.css", "--muted: #a1a1aa"),
          run("pnpm test pricing-contrast", "Plan description 2.56:1 on white"),
        ],
        reply: "The plan descriptions use the placeholder color. On white, the contrast is only **2.56∶1**. The headings and prices already have enough contrast.",
      },
      {
        prompt: "Darken just those descriptions. Keep the rest of the page as it is.",
        steps: [
          edit("src/components/PriceCard.tsx", "text-placeholder", "text-secondary"),
          run("pnpm test pricing-contrast", "Plan description 5.17:1 on white. Dark mode unchanged."),
        ],
        reply: "The plan descriptions now use the secondary text color. Contrast on white rose to **5.17∶1**. I checked the monthly and annual views at both phone and desktop widths. Dark mode is unchanged.",
      },
    ],
  },
  {
    title: "Review the docs", branch: "quickstart-examples",
    turns: [
      {
        prompt: "Try the quickstart as if you’d just cloned Forge. Where would a new contributor get stuck?",
        steps: [
          read("docs/quickstart.md", "pnpm install\npnpm dev"),
          { name: "Glob", type: "search", input: { pattern: "**/package.json" }, output: "package.json\napps/desktop/package.json" },
          read("package.json", '"engines": { "node": ">=22" }'),
          run("pnpm dev", "Missing local configuration file"),
        ],
        reply: "The quickstart skips two prerequisites. It assumes Node 22 is installed, and it starts the dev server before creating the local configuration file.",
      },
      {
        prompt: "Show me the revised setup section.",
        steps: [edit("docs/quickstart.md", "pnpm install\npnpm dev", "pnpm install\ncp .env.example .env.local\npnpm dev")],
        reply: "Here’s the revised section.\n\n### Run Forge locally\n\nInstall Node 22 and pnpm, then run these commands from the repository root on a fresh checkout.\n\n```sh\npnpm install\ncp .env.example .env.local\npnpm dev\n```\n\nOpen the local URL printed by the dev server. The example configuration starts Forge with sample projects.",
      },
    ],
  },
];

type Thread = Pick<SessionIndexItem, "sessionId" | "harness"> & { model?: string };

export function chatEvent(thread: Thread, seq: number, payload: AgentEventPayload, ts = new Date().toISOString()): AgentEvent {
  if (payload.type === "turn_completed" && !payload.usage && payload.stopReason !== "interrupted") {
    payload = { ...payload, usage: turnReceipt(thread.harness, thread.model, payload.durationMs ?? 0) };
  }
  return { id: crypto.randomUUID(), seq, sessionId: thread.sessionId, harness: thread.harness, ts, subagent: null, turnId: null, payload };
}

export function prompt(text: string, baseline: string | null = null, from: MessageSender | null = null): AgentEventPayload {
  return { type: "user_message", text, images: [], issues: [], mcpServers: [], baseline, queued: false, from, cwd: null };
}

export function completed(finalText: string | null, durationMs: number, usage: Usage | null = null): AgentEventPayload {
  return { type: "turn_completed", status: "success", stopReason: finalText ? "end_turn" : "interrupted",
    finalText, usage, durationMs, head: null, authFailed: false };
}

export function decisionTurnKey(events: AgentEvent[], number: number) {
  let promptId: string | undefined;
  let found = false;
  for (const { id, payload } of events) {
    if (payload.type === "user_message" && !payload.queued) {
      promptId = id;
      found = false;
    } else if (payload.type === "tool_call_completed" && !payload.result.isError) {
      const info = payload.result.structured;
      if (info && typeof info === "object" && "openedPull" in info && info.openedPull === number) found = true;
    } else if (found && payload.type === "turn_completed" && payload.stopReason !== "interrupted") {
      return promptId;
    }
  }
}

export function chatHistory(thread: Thread, chat: Chat, modified: number, archived: boolean) {
  const events: AgentEvent[] = [];
  let time = modified - chat.turns.length * 90_000;
  const add = (payload: AgentEventPayload, elapsed = 0) => {
    time += elapsed;
    events.push(chatEvent(thread, events.length + 1, payload, new Date(time).toISOString()));
  };
  const assistant = (text: string) => add({ type: "assistant_text", text, block: null }, 6500);
  for (const [index, turn] of chat.turns.entries()) {
    const start = time;
    add(prompt(turn.prompt, `${thread.sessionId}/turn/${index}`));
    const working = turn === chat.turns.at(-1) ? chat.working : undefined;
    if (working) add({ type: "task_list_updated", todos: working.checklist.map((content, i) =>
      ({ content, status: !archived && i === working.checklist.length - 1 ? "in_progress" : "completed" })) });
    const steps = working ? [...turn.steps, run(working.command, "8 tests passed")] : turn.steps;
    for (const step of steps) {
      const pending = working && !archived && step === steps.at(-1);
      if (pending) assistant(turn.reply);
      const callId = crypto.randomUUID();
      const durationMs = step.type === "shell" ? 5500 : 900;
      add({ type: "tool_call_started", callId, name: step.name, toolType: step.type, input: step.input,
        rawInput: null, title: null }, 2500);
      if (step.type === "subagent_spawn") {
        const agentId = "task-" + callId;
        const { subagent_type: label, description, prompt } = step.input;
        const agent = (payload: AgentEventPayload) => {
          add(payload, 1200);
          events[events.length - 1].subagent = { id: callId, label };
        };
        agent({ type: "subagent_started", agentId, label, description, prompt });
        agent({ type: "subagent_progress", agentId, description, lastTool: "Read", usage: null });
        agent({ type: "subagent_completed", agentId, status: "completed", summary: step.output, usage: null });
      }
      if (step.type === "file_edit") {
        const { file_path, old_string, new_string } = step.input;
        const diff = `@@ -1,${old_string.split("\n").length} +1,${new_string.split("\n").length} @@\n-${old_string.replaceAll("\n", "\n-")}\n+${new_string.replaceAll("\n", "\n+")}\n`;
        add({ type: "file_edits", callId, edits: [{ path: file_path, change: "update", unifiedDiff: diff }] });
      }
      if (pending) break;
      const surface = step.input.command?.startsWith("carbon browser ")
        ? { kind: "browser" as const, title: "Forge · Welcome", url: welcomeUrl, frame: welcomeFrame }
        : step.input.command?.startsWith("carbon canvas ") ? { kind: "canvas" as const, canvas } : undefined;
      add({ type: "tool_call_completed", callId, result: { text: step.output, isError: false, surface,
        structured: step.openedPull ? { openedPull: step.openedPull } : step.archive ? { file: "archive" } : null,
        exitCode: step.type === "shell" ? 0 : null, durationMs, images: [] } }, durationMs);
    }
    const reply = archived && working ? working.finish : turn.reply;
    if (!working || archived) {
      assistant(reply);
      add(completed(reply, time - start, turn.usage));
    }
    time = start + 90_000;
  }
  const offset = modified - Date.parse(events.at(-1)!.ts);
  for (const event of events) event.ts = new Date(Date.parse(event.ts) + offset).toISOString();
  return events;
}
