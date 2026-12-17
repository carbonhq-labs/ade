import { matchesThread, useThreadView } from "@/hooks/useThreadView";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";

import Sidebar, { filterSessions } from "@/components/Sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { moveSpace, orderProjects, projectMove } from "@/lib/space";
import DemoThemeBar from "@/demo/ThemeBar";
import type { Draft } from "@/hooks/useDrafts";
import type { Project, SessionIndexItem, SessionStatus } from "@/types/events";
import "../App.css";

// The page drives Sidebar with faked projects and chats, so the project rows,
// their hover card, menu and Edit project dialog can be judged without an app.
// Saves land in memory.

const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

const project = (path: string, name: string, extra: Partial<Project> = {}): Project => ({
  path,
  name,
  folders: [],
  icon: null,
  color: null,
  pinned: false,
  space: null,
  lastSelected: "",
  remote: null,
  ...extra,
});

const PROJECTS: Project[] = [
  project("/Users/me/Projects/carbonhq/carbon", "carbonhq", {
    folders: ["/Users/me/Projects/carbonhq/t3code-clone"],
    icon: "code",
    pinned: true,
  }),
  project("/Users/me/Projects/nex-tech", "nex-tech", { icon: "globe" }),
  project("/Users/me/Projects/forge-app", "forge-app", { icon: "command" }),
  project("/Users/me/Projects/wondertale", "wondertale", { icon: "lightbulb", color: "blue" }),
  project("/Users/me/Projects/atlas-learning", "atlas-learning", { icon: "academic", color: "red" }),
  project("/Users/me/Projects/subscription-app", "subscription-app"),
];

let n = 0;
const chat = (
  title: string,
  path: string,
  minutes: number,
  extra: Partial<SessionIndexItem> = {},
): SessionIndexItem =>
  ({
    sessionId: `s${++n}`,
    title,
    projectPath: path,
    cwd: path,
    modified: ago(minutes),
    created: ago(minutes + 30),
    status: "idle",
    archived: false,
    pinned: false,
    aside: false,
    parentSessionId: null,
    harness: "claude_code",
    ...extra,
  }) as SessionIndexItem;

const carbon = PROJECTS[0].path;
const ITEMS: SessionIndexItem[] = [
  chat("Improve browser download state", carbon, 3),
  chat("Provide iPhone app SDK", carbon, 20),
  chat("Create Carbon video from reference", carbon, 60),
  chat("Create Carbon product video", carbon, 90),
  chat("Summarize mission completion", carbon, 200),
  chat("Pinned: release checklist", carbon, 3000, { pinned: true }),
  chat("Compare against T3 Code", PROJECTS[0].folders[0], 400),
  chat("Old spike on worktrees", carbon, 9000),
  chat("Set aside: dark mode audit", carbon, 30, { aside: true }),
  chat("Fix landing hero", PROJECTS[1].path, 15),
  chat("Wire the pricing table", PROJECTS[1].path, 120),
  chat("Port CLI to Rust", PROJECTS[2].path, 5),
  chat("Story generator prompt", PROJECTS[3].path, 45),
  chat("Quiz engine", PROJECTS[4].path, 600),
  chat("Scratch notes", "/Users/me/Downloads/scratch", 30),
];
const parent = ITEMS[0].sessionId;
ITEMS.push(chat("Reviewer: browser downloads", carbon, 2, { parentSessionId: parent }));

const STATUS: Record<string, SessionStatus> = {
  [ITEMS[0].sessionId]: "in_progress",
  [ITEMS[1].sessionId]: "completed",
  [ITEMS[9].sessionId]: "completed",
  [ITEMS[11].sessionId]: "in_progress",
};
const ASKING = new Set([ITEMS[12].sessionId]);

const DRAFTS = [
  { id: "d1", prompt: "Draft: refactor the parser", projectPath: carbon, created: ago(10) },
  { id: "d2", prompt: "Draft: write release notes", projectPath: PROJECTS[1].path, created: ago(50) },
] as unknown as Draft[];

export function ProjectSidebarDemo() {
  const threads = useThreadView("Projects", "demo.projects");
  const [projects, setProjects] = useState(PROJECTS);
  const [items, setItems] = useState(ITEMS);
  const [selected, setSelected] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [settled, setSettled] = useState(false);
  const [draftsShown, setDraftsShown] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const say = (line: string) => setLog((l) => [line, ...l].slice(0, 6));

  const shown = filterSessions(
    items.filter(i => Boolean(i.archived) === settled &&
      (settled || matchesThread(threads.filter, i, STATUS[i.sessionId] ?? i.status, ASKING.has(i.sessionId)))),
    search,
  );

  return (
    <TooltipProvider>
      <DemoThemeBar />
      <div className="flex gap-6 p-3">
        <div className="flex h-[760px] rounded-xl border border-border">
          <Sidebar threads={threads}
            items={shown}
            search={search}
            onSearchChange={setSearch}
            searchOpen={searchOpen}
            onSearchOpenChange={setSearchOpen}
            statusBySession={STATUS}
            askingSessions={ASKING}
            prFor={() => undefined}
            selectedSessionId={selected}
            collapsed={false}
            onSelect={setSelected}
            groups={[]}
            onDropSession={() => {}}
            onNewSession={() => say("New task")}
            drafts={DRAFTS}
            draftsShown={draftsShown}
            onToggleDrafts={() => { setSettled(false); setDraftsShown(v => !v); }}
            openDraftId={null}
            onOpenDraft={(id) => say(`Open draft ${id}`)}
            onDeleteDraft={(id) => say(`Delete draft ${id}`)}
            onSetFlags={async (id, flags) => {
              setItems((list) => list.map((i) => (i.sessionId === id ? { ...i, ...flags } : i)));
              say(`Flags ${id}: ${JSON.stringify(flags)}`);
            }}
            onFork={async () => {}}
            onDelete={async (id) => setItems((list) => list.filter((i) => i.sessionId !== id))}
            onDetach={async () => {}}
            onMarkUnread={() => {}}
            archivedShown={settled}
            archivedRequested={settled}
            onToggleArchived={() => { setDraftsShown(false); setSettled(v => !v); }}
            projects={projects}
            space={null}
            profiles={[]}
            profileAppearances={{}}
            onProfileChange={() => {}}
            onNewSessionInProject={(path) => say(`New chat in ${path}`)}
            onUpdateProject={async (path, edit) => {
              if (edit.name === "fail") throw new Error("no such directory: /Users/me/Projects/nex-tech");
              setProjects((list) =>
                list.map((p) =>
                  p.path === path
                    ? {
                      ...p, name: edit.name || p.name, path: edit.folders[0], folders: edit.folders.slice(1),
                      ...(edit.replaceAppearance ? { icon: edit.icon, color: edit.color } : {}),
                    }
                    : p,
                ),
              );
              say(`Saved ${edit.name}: ${edit.folders.join(", ")}`);
            }}
            onMoveProject={(path, target) => {
              setProjects((list) => {
                const move = projectMove(list, path, target);
                if (!move) return list;
                const order = moveSpace(list.map((p) => p.path), path, move.delta);
                return orderProjects(list, order).map((p) =>
                  p.path === path ? { ...p, pinned: move.pinned ?? p.pinned } : p,
                );
              });
            }}
            onSetProjectPinned={(path, pinned) => {
              setProjects((list) => list.map((p) => (p.path === path ? { ...p, pinned } : p)));
              say(`${pinned ? "Pinned" : "Unpinned"} ${path}`);
            }}
            onRemoveProject={(path) => {
              setProjects((list) => list.filter((p) => p.path !== path));
              say(`Removed ${path}`);
            }}
            onArchiveChats={(ids) => {
              setItems((list) => list.map((i) => (ids.includes(i.sessionId) ? { ...i, archived: true } : i)));
              say(`Archived ${ids.length} chats`);
            }}
            updateStatus={null}
            updateManual="idle"
          />
        </div>
        <div className="flex flex-col gap-2 text-ui">
          <strong>Project sidebar</strong>
          <p className="max-w-80 text-muted-foreground">
            carbonhq is pinned and has two folders. A question waits in wondertale and a turn runs in
            forge-app: close those to see the mark. Name a project “fail” in Edit project to see a refused save.
          </p>
          <button type="button" className="w-fit rounded-md border border-border px-2 py-1" onClick={() => void foldCheck().then(say)}>
            Run fold check
          </button>
          <ul className="flex flex-col gap-1 text-muted-foreground" aria-live="polite">
            {log.map((line, i) => <li key={i}>{line}</li>)}
          </ul>
        </div>
      </div>
    </TooltipProvider>
  );
}

/// Closes and reopens carbonhq, reading its block of chats' height every 40ms, so
/// the fold can be judged where a screenshot cannot catch it mid-flight.
async function foldCheck(): Promise<string> {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const project = [...document.querySelectorAll<HTMLElement>("[aria-expanded]")].find((e) =>
    e.textContent?.includes("carbonhq"),
  );
  if (!project) return "Fold check: no carbonhq row";
  const height = () => {
    const row = project.nextElementSibling as HTMLElement | null;
    return row && !row.hasAttribute("aria-expanded") ? Math.round(row.getBoundingClientRect().height) : 0;
  };
  const sample = async () => {
    const out: number[] = [];
    for (let i = 0; i < 7; i++) {
      out.push(height());
      await wait(40);
    }
    return out.join(" ");
  };
  const open = height();
  project.click();
  const closing = await sample();
  await wait(200);
  const closed = height();
  project.click();
  const opening = await sample();
  await wait(300);
  return `Fold check: open ${open} · closing ${closing} · closed ${closed} · opening ${opening} · settled ${height()}`;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<React.StrictMode><ProjectSidebarDemo /></React.StrictMode>);
