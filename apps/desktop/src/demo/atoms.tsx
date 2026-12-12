import { useEffect, useRef, useState } from "react";
import ReactDOM from "react-dom/client";

import AtomAvatar, { ATOM_PRESENCE_LABEL } from "@/components/atoms/AtomAvatar";
import { applyMove, FAVORITES_FULL, favoritesFull, FAVORITES_MAX, toggleFavorite, type AtomMove } from "@/components/atoms/atomOrder";
import AtomPanel from "@/components/atoms/AtomPanel";
import AppShell from "@/components/layout/AppShell";
import { SidebarToggle } from "@/components/Sidebar";
import AtomTools, { AtomToolButtons } from "@/components/atoms/AtomTools";
import { toggleAtomDetails, toggleAtomPane, useAtomDocks, type AtomDock } from "@/components/atoms/atomDock";
import type { PaneState } from "@/hooks/useSessions";
import { useHotkey } from "@/hooks/useHotkey";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import AtomsPage from "@/components/atoms/AtomsPage";
import type { Atom, AtomInventory, AtomPresence, AtomTask, MemoryFile } from "@/components/atoms/types";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { SessionIndexItem, SessionStatus } from "@/types/events";
import "../App.css";

const ROOT = "/Users/me/.carbon/atoms";
const schedule = (time: string, frequency: "daily" | "weekdays" | "interval" = "weekdays", every: number | null = null) =>
  ({ frequency, time, timezone: "Europe/Paris", date: null, weekday: null, every });
const soon = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

const ATOMS: Atom[] = ([
  {
    id: "a1", name: "Atlas", role: "General assistant. Answers questions and runs work across your projects.",
    look: "carbon", harness: "claude_code", sessionId: "s-atlas", folder: `${ROOT}/a1`, template: "general",
    created: soon(-600), routines: [],
  },
  {
    id: "a2", name: "Triage", role: "Watches Linear and GitHub issues, sorts them, and starts sessions on the ready ones.",
    look: "tripod", harness: "claude_code", sessionId: "s-triage", folder: `${ROOT}/a2`, template: "triage",
    created: soon(-500),
    routines: [{
      id: "r1", name: "Triage new issues", enabled: true, nextRun: soon(40), check: "gh issue list --json number,updatedAt",
      prompt: "Look for issues opened or changed since your last triage.", schedule: schedule("09:00:00", "interval", 30),
      last: { at: soon(-30), outcome: "unchanged", detail: null },
    }, {
      id: "r1b", name: "Failed deploys", enabled: true, nextRun: null, check: null,
      prompt: "Find why the deploy failed and say what to do.", schedule: schedule("09:00:00"),
      board: { channel: "deploys", mode: "events", messages: "threads", labels: ["state=failed"], schema: null, mention: null, reply: true },
      last: { at: soon(-90), outcome: "sent", detail: "Board #41 from @ada" },
    }],
    board: {
      enabled: true, channel: "atoms/triage", others: [], follows: ["dev", "carbon/triage"], profile: "triage",
      mention: "@ada/triage", live: { state: "following", detail: null },
    },
  },
  {
    id: "a3", name: "Briefing", role: "Writes a morning briefing: yesterday's sessions, open PRs and today's issues.",
    look: "halo", harness: "codex", sessionId: "s-brief", folder: `${ROOT}/a3`, template: "briefing",
    created: soon(-400),
    routines: [{
      id: "r2", name: "Morning briefing", enabled: true, nextRun: soon(900), check: null,
      prompt: "Write my morning briefing.", schedule: schedule("08:30:00"),
      last: { at: soon(-500), outcome: "sent", detail: null },
    }],
  },
  {
    id: "a4", name: "New Atom", role: "", look: "octa", harness: "claude_code", sessionId: "s-blank",
    folder: `${ROOT}/a4`, template: "blank", created: soon(-5), routines: [],
  },
  {
    id: "a5", name: "Scout", role: "Waits for research tasks.", look: "pair", harness: "codex",
    sessionId: "s-scout", folder: `${ROOT}/a5`, template: "general", created: soon(-20), routines: [],
  },
  {
    id: "a6", name: "Ops", role: "Runs project checks.", look: "twin", harness: "claude_code",
    sessionId: "s-ops", folder: `${ROOT}/a6`, template: "ops", created: soon(-10), routines: [],
  },
  // Long content for judging the details panel at its narrowest (#271).
  {
    id: "a7", name: "Infrastructure-and-release-pipeline-watcher-for-carbonhq-desktop",
    role: "Watches every release pipeline, notarization run and Cloudflare deploy across /Users/me/Projects/clients/very-long-organisation-name/carbonhq-desktop-monorepo-checkout.",
    look: "halo", harness: "claude_code", sessionId: "s-long", folder: `${ROOT}/a7`, template: "ops", created: soon(-3),
    routines: [{
      id: "r3", name: "Check-the-notarization-queue-and-the-cloudflare-failover-deploy-every-morning", enabled: true,
      nextRun: soon(120), check: "gh run list -R matthieu-pm/carbonhq --workflow release-cli.yml --json status,conclusion,headBranch",
      prompt: "Report failures.", schedule: schedule("07:45:00", "interval", 15),
      last: { at: soon(-15), outcome: "failed", detail: "gh: command exited 1 · HTTP 403: API rate limit exceeded for installation ID 48213377 (https://docs.github.com/rest/overview/rate-limits-for-the-rest-api)" },
    }],
  },
] as Omit<Atom, "favorite">[]).map((atom, i) => ({ ...atom, favorite: i === 0 }));

const item = (sessionId: string, title: string, status: SessionStatus, branch: string) =>
  ({ sessionId, title, status, branch, projectPath: "/Users/me/carbon", cwd: "/Users/me/carbon" }) as SessionIndexItem;
const TASKS: Record<string, AtomTask[]> = {
  a1: [
    { item: item("c1", "Fix the login redirect loop", "in_progress", "worktree-amber-fox"), waiting: true, running: true, pr: null },
    { item: item("c2", "Add retry to the HTTP client", "completed", "worktree-calm-bay"), waiting: false, running: false, pr: "open" },
    { item: item("c3", "Update the changelog", "in_progress", "worktree-tidy-oak"), waiting: false, running: true, pr: null },
    // Long enough to overflow the "Waiting on you" strip at any width.
    { item: item("c6", "Migrate every remaining settings panel to the shared form primitives and remove the old validation helpers they still import", "in_progress", "worktree-long-reed"), waiting: true, running: true, pr: null },
  ],
  a5: [{ item: item("c5", "Research", "in_progress", "main"), waiting: false, running: true, pr: null }],
  a2: [{ item: item("c4", "CBN-412 Sidebar flicker", "idle", "worktree-soft-elm"), waiting: false, running: false, pr: "merged" }],
  a7: [
    { item: item("c6", "Investigate-why-the-notarization-step-hangs-on-the-arm64-runner-after-stapling-the-dmg", "in_progress",
      "worktree-request-01a24c3c-bae1-7112-89bb-5680693280fa"), waiting: true, running: true, pr: "open" },
    { item: item("c7", "Move the Cloudflare failover deploy onto the shared R2 bucket and drop the per-branch preview workers", "completed",
      "worktree-extremely-long-branch-name-for-the-cloudflare-failover"), waiting: false, running: false, pr: "merged" },
  ],
};
const STATUS: Record<string, SessionStatus> = { "s-long": "in_progress", "s-ops": "in_progress", "s-atlas": "idle", "s-triage": "in_progress", "s-brief": "completed", "s-blank": "idle" };

const MEMORY: Record<string, MemoryFile[]> = {
  a1: [
    { path: "AGENTS.md", modified: soon(-60), text: "# Atlas\n\nGeneral assistant. Answers questions and runs work across your projects.\n\n## Standing rules\n\n- Keep replies under five lines.\n" },
    { path: "memory/2026-12-04-prefers-worktrees.md", modified: soon(-900), text: "Matthieu wants every change in its own worktree and PR, never on main." },
    { path: "memory/2026-12-01-azerty.md", modified: soon(-3000), text: "Types on AZERTY: avoid ⌥ letter shortcuts." },
  ],
  a7: [
    { path: "AGENTS.md", modified: soon(-60), text: "# Infrastructure-and-release-pipeline-watcher-for-carbonhq-desktop\n\nWatches every release pipeline.\n" },
    { path: "memory/2026-12-05-notarization-credentials-live-in-the-keychain-profile-named-carbon-notary-not-in-env.md", modified: soon(-120),
      text: "/Users/me/Projects/clients/very-long-organisation-name/carbonhq-desktop-monorepo-checkout/apps/desktop/src-tauri/tauri.conf.json holds the signing identity." },
  ],
};
const LONG_SESSION = {
  olderBefore: null,
  events: [{ id: "l1", sessionId: "s-long", seq: 1, ts: "", turnId: null, subagent: null, harness: "claude_code", payload: {
    type: "assistant_text", block: null,
    text: "See `/Users/me/Projects/clients/very-long-organisation-name/carbonhq-desktop-monorepo-checkout/apps/desktop/src-tauri/src/harness/claude_code/notarization-and-stapling-report-2026-12-05.md` and [the failing release run on GitHub Actions for the arm64 notarization step](https://github.com/matthieu-pm/carbonhq/actions/runs/123456789).",
  } }],
};

const log: string[] = [];

const IDLE_PANE: PaneState = {
  session: null, busy: false, working: null, backgroundTaskCount: 0, liveTaskIds: new Set(),
  compacting: false, apiRetry: null, queuedMessages: [],
};

/// Reads the open details panel for #271: whether anything still overflows it,
/// and how the routine's schedule and next-run rows fit, cut and title themselves.
function panelWidthCheck(): string {
  const panel = document.getElementById("atom-details");
  if (!panel) return "width check: open the details panel first";
  const fit = (el: HTMLElement | null) => {
    if (!el) return "not on the page";
    const cut = el.scrollWidth > el.clientWidth;
    const ellipsis = getComputedStyle(el).textOverflow === "ellipsis";
    const title = el.title === el.textContent ? "full title" : el.title ? "PARTIAL title" : "NO title";
    return `scroll ${el.scrollWidth}/client ${el.clientWidth}, ${cut ? (ellipsis ? "cut with ellipsis" : "CUT WITHOUT ELLIPSIS") : "fits"}, ${title}`;
  };
  const card = panel.querySelector<HTMLElement>("[role=tabpanel] section.rounded-xl");
  const untitled = [...panel.querySelectorAll<HTMLElement>("*")].filter(el =>
    el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === "ellipsis" && el.title !== el.textContent);
  const name = (el: HTMLElement) => el.getAttribute("aria-label") ?? `${el.tagName.toLowerCase()} “${el.textContent?.slice(0, 20)}”`;
  const edge = panel.getBoundingClientRect().left + panel.clientWidth + 0.5;
  const all = [...panel.querySelectorAll<HTMLElement>("*")].filter(el => el.getClientRects().length);
  const past = all.filter(el => el.getBoundingClientRect().right > edge && !el.closest(".overflow-hidden, .truncate, .atom-library-list")).map(name);
  // Text spilling out of a box with visible overflow widens the panel without widening any box.
  const spilling = all.filter(el => el.scrollWidth > el.clientWidth && el.clientWidth > 0
    && getComputedStyle(el).overflowX === "visible" && el.children.length === 0).map(name);
  return [
    `width check @ panel ${panel.clientWidth}px`,
    `panel scroll ${panel.scrollWidth}/client ${panel.clientWidth}`,
    `past the edge: ${past.length ? past.slice(0, 4).join(", ") : "none"}`,
    `text spilling out: ${spilling.length ? spilling.slice(0, 4).join(", ") : "none"}`,
    `schedule: ${fit(card?.querySelector<HTMLElement>(":scope > p") ?? null)}`,
    `next run: ${fit(card?.querySelector<HTMLElement>(":scope > p > span") ?? null)}`,
    `cut lines without a full title: ${untitled.length}`,
  ].join(" | ");
}

Object.assign(window, {
  __TAURI_INTERNALS__: {
    invoke: async (command: string, args?: { cmd?: string; args?: Record<string, unknown> }) => {
      const cmd = command === "server_invoke" ? args?.cmd : command;
      const params = (command === "server_invoke" ? args?.args : args) as Record<string, unknown> | undefined;
      if (cmd === "atom_memory") return MEMORY[params!.id as string] ?? [MEMORY.a1[0]];
      if (cmd === "preview_automation") return soon(60);
      if (cmd === "get_session_by_id") return params!.sessionId === "s-long" ? LONG_SESSION : null;
      if (cmd === "agent_availability") return [{ harness: "grok", available: false }];
      // One shell per pane, printing a line, so the Terminal tab has something to show.
      if (cmd === "terminal_open") return [{ id: params!.id, number: 1 }];
      if (cmd === "terminal_resize" || cmd === "terminal_write" || cmd === "terminal_close") return null;
      if (cmd === "terminal_read") {
        if (params!.wait) return new Promise(() => {});
        const data = btoa("demo shell in the Atom's folder\r\n$ ");
        return { start: 0, data, exited: false, end: atob(data).length };
      }
      // New Atom's Board step: `?board=off`, `?board=empty` or `?board=error` shows its notices.
      if (cmd === "board_overview") {
        const board = new URLSearchParams(location.search).get("board");
        if (board === "error") throw new Error("Board isn't running.");
        const channels = ["dev", "deploys", "www/production", "www/staging", "support", "atoms/nova"].map((path) => ({
          path, shared: path === "support", readers: path === "support" ? ["Grace"] : [], unread: 0, followers: [],
        }));
        return { state: board === "off" ? "off" : "on", channels: board ? [] : channels, counts: { inbox: 0, threads: 0, mentions: 0, tasks: 0 } };
      }
      if (cmd?.startsWith("atom_")) {
        log.push(`${cmd} ${JSON.stringify(params)}`);
        window.dispatchEvent(new Event("demo-log"));
        return cmd === "atom_create" ? "a4" : null;
      }
      // The side pane's git, GitHub and browser reads find nothing to read,
      // as they would in an Atom's folder; a null would read as an answer.
      if (cmd === "work_status") return { dirty: 0, branch: null, upstream: null, ahead: 0, behind: 0, defaultBranch: null };
      if (cmd === "head_tree") return null;
      throw `${cmd}: not available in this demo`;
    },
    transformCallback: () => 0,
  },
});

function Demo() {
  const [selected, setSelected] = useState<string | null>("a1");
  const [atoms, setAtoms] = useState(ATOMS);
  const atomsNow = useRef(atoms);
  atomsNow.current = atoms;
  const [preview, setPreview] = useState<AtomPresence>("idle");
  const [lines, setLines] = useState<string[]>([]);
  const [empty, setEmpty] = useState(false);
  // Memory and routine calls go through the mocked bridge rather than `act`.
  useEffect(() => {
    const sync = () => setLines([...log]);
    window.addEventListener("demo-log", sync);
    return () => window.removeEventListener("demo-log", sync);
  }, []);
  const inventory: AtomInventory = { root: ROOT, atoms: empty ? [] : atoms };
  const atom = inventory.atoms.find(a => a.id === selected) ?? inventory.atoms[0];
  const [collapsed, setCollapsed] = useLocalStorage("ade.sidebarCollapsed", false);
  // Fills the grid to its cap with stand-ins, for the refusal.
  const fillFavorites = () => setAtoms((prev) => {
    const missing = FAVORITES_MAX - prev.filter((a) => a.favorite).length;
    const extra = Array.from({ length: Math.max(0, missing) }, (_, i): Atom => ({
      ...prev[0], id: `fill-${i}`, name: `Helper ${i + 1}`, role: "", look: `auto-fill-${i}`, sessionId: `s-fill-${i}`, routines: [], favorite: true,
    }));
    return [...extra, ...prev];
  });
  const moveAtom = async (move: AtomMove) => {
    log.push(`atom_move ${JSON.stringify(move)}`);
    setLines([...log]);
    const next = applyMove(atomsNow.current, move);
    if (next === atomsNow.current) throw new Error(FAVORITES_FULL);
    atomsNow.current = [...next];
    setAtoms(atomsNow.current);
  };
  const docks = useAtomDocks();
  const dock = atom ? docks.dockFor(atom) : null;
  const changeDock = (update: (dock: AtomDock) => AtomDock) => atom && docks.change(atom, update);
  const [rail, setRail] = useState<HTMLDivElement | null>(null);
  const [mainHost, setMainHost] = useState<HTMLDivElement | null>(null);
  const [viewsHost, setViewsHost] = useState<HTMLDivElement | null>(null);
  const toggleSidebar = () => setCollapsed(open => !open);
  const toggleDetails = () => changeDock(toggleAtomDetails);
  useHotkey("sidebar.toggle", toggleSidebar);
  useHotkey("panel.toggle", () => changeDock(toggleAtomPane), { enabled: !!atom });
  const openSession = (id: string) => {
    log.push(`open ${id}`);
    setLines([...log]);
  };
  const act = async <T,>(command: string, args: Record<string, unknown>) => {
    if (command === "atom_set_look" && typeof args.look === "string") {
      const look = args.look;
      setAtoms((prev) => prev.map((atom) => atom.id === args.id ? { ...atom, look } : atom));
    }
    // A reset is a new chat for the same Atom, as `atoms::reset` does it.
    if (command === "atom_reset") {
      setAtoms((prev) => prev.map((atom) => atom.id === args.id ? { ...atom, sessionId: crypto.randomUUID() } : atom));
    }
    log.push(`${command} ${JSON.stringify(args)}`);
    setLines([...log]);
    // An Atom named Nova would adopt the unowned atoms/nova, so its step hides it.
    if (command === "atom_own_channel") {
      return `atoms/${String(args.name).toLowerCase().replace(/[^a-z0-9]+/g, "-")}` as T;
    }
    if (command === "atom_create") {
      const id = crypto.randomUUID();
      const atom: Atom = { id, name: String(args.name), look: String(args.look), harness: args.harness as Atom["harness"],
        role: "", routines: [], template: null, folder: ROOT + "/" + id, sessionId: crypto.randomUUID(), created: soon(0), favorite: false };
      setAtoms(prev => [...(empty ? [] : prev), atom]);
      setEmpty(false);
      return id as T;
    }
    return null as T;
  };
  return (
    <TooltipProvider>
      <div className="flex h-screen flex-col bg-background text-foreground">
        <header className="flex items-center gap-3 border-b border-border px-4 py-2 text-sm">
          <span className="font-medium">Atoms (CBN-355)</span>
          <span className="text-muted-foreground">Chat and composer are stand-ins; actions are logged below.</span>
          <Button size="sm" variant="secondary" onClick={() => setEmpty(!empty)}>{empty ? "With Atoms" : "No Atoms"}</Button>
          <Button size="sm" variant="secondary" onClick={() => { log.push(panelWidthCheck()); setLines([...log]); }}>Run width check</Button>
          <Button size="sm" variant="secondary" onClick={fillFavorites}>Fill favorites ({FAVORITES_MAX})</Button>
        </header>
        <div className="flex min-h-0 flex-1">
          <AppShell
            rail={null}
            sidebar={null}
            sidebarMode={collapsed ? "hidden" : "docked"}
            header={
              <div className="flex">
                <div className="flex h-(--titlebar-h) min-w-0 flex-1 items-center px-3">
                  <SidebarToggle onToggle={toggleSidebar} expanded={!collapsed} />
                  <div ref={setViewsHost} className="contents" />
                  {atom && dock && <AtomToolButtons atom={atom} dock={dock} onDock={changeDock} />}
                </div>
                {dock?.open && <div ref={setRail} className="relative mr-2 flex shrink-0 items-center" />}
              </div>
            }
            terminal={atom && dock && (
              <AtomTools key={`${atom.id}:${atom.sessionId}`} atom={atom} dock={dock} onDock={changeDock}
                pane={{ ...IDLE_PANE, session: (atom.sessionId === "s-long" ? LONG_SESSION : null) as PaneState["session"] }}
                item={null} rail={rail} mainHost={mainHost} viewsHost={viewsHost} visible projects={[]} onStopTask={openSession}
                details={<AtomPanel atom={atom} tasks={TASKS[atom.id] ?? []} open={dock.main === "atom" || (dock.open && dock.active === "atom")} agents={["claude_code","codex","grok"]} presence={preview} favorite={atom.favorite} favoriteRefusal={favoritesFull(atoms) ? FAVORITES_FULL : undefined} onToggleFavorite={() => toggleFavorite(atoms, atom, moveAtom)} act={act} onOpenSession={openSession} />} />
            )}
            footer={null}
            pageOpen
            page={<AtomsPage detailsOpen={!!dock?.open && dock.active === "atom"} onToggleDetails={toggleDetails} onMoveAtom={moveAtom}
              mainHost={setMainHost} fullView={!!dock && dock.main !== "chat"}
              sidebarCollapsed={collapsed}
              inventory={inventory}
              error=""
              act={act}
              harness="claude_code"
              agents={["claude_code", "codex", "grok"]}
              selectedId={selected}
              onSelect={setSelected}
              tasks={(atom) => TASKS[atom.id] ?? []}
              status={(id) => STATUS[id] ?? "idle"}
              thinking={(id) => id === "s-triage"}
              asking={new Set()}
              chat={(atom) => (
                <div className="m-auto flex max-w-md flex-col items-center gap-5 px-6">
                  <AtomAvatar look={atom.look} presence={preview} size={120} />
                  <div role="group" aria-label="Preview avatar state" className="flex flex-wrap justify-center gap-1">
                    {(Object.keys(ATOM_PRESENCE_LABEL) as AtomPresence[]).map((state) => (
                      <Button key={state} size="sm" variant={state === preview ? "secondary" : "ghost"}
                        className="capitalize" aria-pressed={state === preview} onClick={() => setPreview(state)}>
                        {state}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              composer={(atom) => (
                <div className="mx-auto mb-3 w-full max-w-3xl px-4">
                  <div className="rounded-2xl border border-border bg-composer px-4 py-3 text-ui text-muted-foreground">
                    Message {atom.name}…
                  </div>
                </div>
              )}
              onOpenSession={openSession}
            />}
          >{null}</AppShell>
        </div>
        <ul className="max-h-24 overflow-y-auto border-t border-border px-4 py-1 font-mono text-xs">
          {lines.map((line, i) => <li key={i}>{line}</li>)}
        </ul>
        <DemoThemeBar />
      </div>
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
