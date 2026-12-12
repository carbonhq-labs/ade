import type { ArtId } from "./art";

/// What the roadmap page lists. Statuses follow the release channels:
/// `shipped` is in a stable release, `early` is on the beta channel only,
/// `progress` is being built now, `planned` is in the backlog. Move an item
/// when that changes, since a promised feature here reads as a bug report.

export type Status = "shipped" | "early" | "progress" | "planned";

/// Statuses whose cards take upvotes: everything not yet in a stable release.
export const VOTABLE: ReadonlySet<Status> = new Set(["early", "progress", "planned"]);

export type Item = {
  title: string;
  body: string;
  status: Status;
  /// A docs path, served under `/docs`.
  docs?: string;
  /// Takes two columns of the grid on wide screens, and draws its art wide.
  wide?: boolean;
  art: ArtId;
};

export type Theme = {
  id: string;
  lead: string;
  rest: string;
  blurb: string;
  items: Item[];
};

export const THEMES: Theme[] = [
  {
    id: "atoms",
    lead: "Atoms.",
    rest: "An assistant you come back to.",
    blurb: "Give an Atom a role, then let it remember, run routines and hand off work.",
    items: [
      {
        title: "An assistant with memory",
        art: "atom-memory",
        body: "Give your Atom a role and a look. It keeps its own chat, and you can read or edit what it remembers in its Library.",
        status: "early",
        docs: "/using-carbon/atoms#set-its-role-and-review-memory",
        wide: true,
      },
      {
        title: "Scheduled routines",
        art: "atom-routines",
        body: "Run a recurring check even after closing the app, as long as the Carbon server stays running.",
        status: "early",
        docs: "/using-carbon/atoms#create-a-routine",
      },
      {
        title: "Hand off to a task",
        art: "atom-tasks",
        body: "Start work in a separate project session, then follow that task from your Atom’s Activity.",
        status: "early",
        docs: "/using-carbon/atoms#follow-a-delegated-task",
      },
      {
        title: "Answer in the Atom chat",
        art: "atom-questions",
        body: "When a task your Atom started directly asks a question or needs permission, answer without leaving the Atom chat.",
        status: "early",
        docs: "/using-carbon/atoms#follow-a-delegated-task",
      },
      {
        title: "Pick up where you left off",
        art: "atom-tabs",
        body: "Each Atom keeps its own tabs and last view, so you can switch away and return to the same place.",
        status: "early",
        docs: "/using-carbon/atoms#follow-a-delegated-task",
      },
      {
        title: "Atom Boards Backend",
        art: "atoms-board",
        body: "Give each Atom a private Board channel. Mention it in a channel it follows to bring it into a thread, or trigger a routine from a Board message.",
        status: "early",
      },
      {
        title: "Atom Boards UI",
        art: "atoms-board-ui",
        body: "Browse Board channels from the Atoms page. Mention an Atom in the conversation and read its reply in a thread beside it.",
        status: "early",
        wide: true,
      },
      {
        title: "Share Atoms",
        art: "atom-gallery",
        body: "Publish an Atom to a gallery, or add one someone else made, with its role and routines.",
        status: "planned",
      },
    ],
  },
  {
    id: "coding",
    lead: "Coding.",
    rest: "Every agent, side by side.",
    blurb: "Many sessions at once, each with its own branch, diff and browser.",
    items: [
      {
        title: "Every harness in one app",
        art: "harnesses",
        body: "Claude Code, Codex, Grok, pi and fx, on the subscriptions you already have.",
        status: "shipped",
        docs: "/using-carbon/agents",
        wide: true,
      },
      {
        title: "A worktree per session",
        art: "worktrees",
        body: "Each session gets its own branch and checkout, so agents never collide.",
        status: "shipped",
        docs: "/using-carbon/worktrees",
      },
      {
        title: "Changes and pull requests",
        art: "changes",
        body: "See what each turn changed, then open and follow the PR from the same panel.",
        status: "shipped",
        docs: "/using-carbon/reviewing-work",
      },
      {
        title: "Approvals and questions",
        art: "approvals",
        body: "Allow a tool call or answer an agent's questions right in the chat.",
        status: "shipped",
        docs: "/using-carbon/permissions",
      },
      {
        title: "Linear and GitHub issues",
        art: "issues",
        body: "Browse issues, start a session on one, and keep its status current.",
        status: "shipped",
        docs: "/settings/issues",
      },
      {
        title: "Crew",
        art: "crew",
        body: "Agents start sessions of their own, hand off work and report back.",
        status: "shipped",
        docs: "/cli/orchestration",
        wide: true,
      },
      {
        title: "Local dictation",
        art: "dictation",
        body: "Speak a prompt. Transcription runs on your Mac.",
        status: "shipped",
        docs: "/settings/dictation",
      },
      {
        title: "A browser per session",
        art: "browser",
        body: "Agents open your dev server, click through it and record what they built.",
        status: "shipped",
        docs: "/cli/browser",
        wide: true,
      },
      {
        title: "Inspect and Ask",
        art: "inspect",
        body: "Click an element or drag over an area, add a note, and hand it to the agent.",
        status: "early",
      },
      {
        title: "Terminals",
        art: "terminals",
        body: "Open a shell beside the session. It keeps running when you hide it.",
        status: "early",
      },
      {
        title: "Automations",
        art: "automations",
        body: "Run a prompt once or on a schedule. Each run opens a fresh session.",
        status: "early",
        docs: "/cli/automations",
      },
      {
        title: "Read a crew member's transcript",
        art: "transcript",
        body: "Let a session read what the sessions it started said, not just their status.",
        status: "planned",
      },
    ],
  },
  {
    id: "design",
    lead: "Design.",
    rest: "Your real product on a canvas.",
    blurb: "A canvas made of real HTML and CSS, so you and your agents work on the same thing.",
    items: [
      {
        title: "Design workspace",
        art: "workspace",
        body: "Project canvases with frames, text and layers, open beside the chat.",
        status: "early",
        docs: "/using-carbon/canvases",
        wide: true,
      },
      {
        title: "Layout and inspector",
        art: "layout",
        body: "Flex, grid, fills, strokes and effects, laid out the way the browser does.",
        status: "early",
      },
      {
        title: "Vector drawing",
        art: "vector",
        body: "Pen and Pencil tools, path editing, and SVG in and out.",
        status: "early",
      },
      {
        title: "Figma import",
        art: "figma",
        body: "Paste a frame's link and get editable layers.",
        status: "early",
      },
      {
        title: "React layers",
        art: "react",
        body: "Live components on the board, with npm packages and Tailwind.",
        status: "early",
      },
      {
        title: "Code out",
        art: "codeOut",
        body: "Export layers as JSX with computed CSS and their images.",
        status: "early",
      },
      {
        title: "Comments and markup",
        art: "comments",
        body: "Pin feedback on a canvas and send the thread to the agent.",
        status: "early",
      },
      {
        title: "Canvas for agents",
        art: "canvasCli",
        body: "Agents read, build and edit canvases with the carbon CLI.",
        status: "early",
        docs: "/cli/canvas",
      },
      {
        title: "Managed previews",
        art: "previews",
        body: "Start and stop a task's dev server from Carbon.",
        status: "early",
      },
      {
        title: "Your running app on the canvas",
        art: "capture",
        body: "Capture a screen of your app as layers, then hand the design back to code.",
        status: "progress",
      },
      {
        title: "Components",
        art: "components",
        body: "Reusable components and variants, kept in sync across a canvas.",
        status: "progress",
      },
      {
        title: "Canvas MCP server",
        art: "canvasMcp",
        body: "Let agents outside Carbon read and edit your canvases.",
        status: "progress",
      },
      {
        title: "Design alternatives",
        art: "alternatives",
        body: "Give one brief to several agents and compare what comes back.",
        status: "planned",
      },
      {
        title: "Inspect to code",
        art: "inspectCode",
        body: "Map an element in the browser to the component and token in your repo.",
        status: "planned",
      },
    ],
  },
  {
    id: "platform",
    lead: "Platform.",
    rest: "Runs where your work is.",
    blurb: "On your Mac, on a server, or in your pocket.",
    items: [
      {
        title: "Sessions outlive the app",
        art: "background",
        body: "Agents run in a background server, so quitting Carbon stops nothing.",
        status: "shipped",
        wide: true,
      },
      {
        title: "Linux servers",
        art: "linux",
        body: "Install Carbon on a server in one line and work on it from your Mac.",
        status: "shipped",
        docs: "/server",
      },
      {
        title: "Remote access",
        art: "remote",
        body: "Reach your Mac's sessions from another machine.",
        status: "shipped",
        docs: "/reference/remote-access",
      },
      {
        title: "The carbon CLI",
        art: "cli",
        body: "Sessions, drafts, issues and the browser, from any agent or terminal.",
        status: "shipped",
        docs: "/cli",
      },
      {
        title: "Share a dev server",
        art: "share",
        body: "A public link to a session's dev server, gone when the session ends.",
        status: "shipped",
        docs: "/cli/share",
      },
      {
        title: "Profiles",
        art: "profiles",
        body: "Group projects and switch between them, with notifications for each.",
        status: "shipped",
        docs: "/using-carbon/profiles",
      },
      {
        title: "Carbon for iPhone",
        art: "phone",
        body: "Follow and answer your sessions from your phone.",
        status: "early",
        docs: "/reference/remote-access",
      },
      {
        title: "Spaces",
        art: "spaces",
        body: "Pages, slide decks and recordings that you and your agents write together.",
        status: "early",
        docs: "/using-carbon/spaces",
      },
      {
        title: "Shared MCP connections",
        art: "sharedMcp",
        body: "Connect a server once and every agent can use it.",
        status: "early",
        docs: "/settings/mcp",
      },
      {
        title: "One-time secrets",
        art: "secrets",
        body: "Hand an agent a credential for one command, never through the chat.",
        status: "early",
        docs: "/cli/secrets",
      },
      {
        title: "Safer spawned sessions",
        art: "safer",
        body: "A session an agent starts never gets more freedom than its parent.",
        status: "planned",
      },
      {
        title: "Carbon Mods",
        art: "mods",
        body: "Add themes, panels and slash commands to Carbon, and install mods other people made.",
        status: "planned",
      },
    ],
  },
];
