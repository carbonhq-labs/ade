import { matchesThread, useThreadView } from "@/hooks/useThreadView";
import React, { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";

import Sidebar from "@/components/Sidebar";
import ProjectSelector from "@/components/composer/ProjectSelector";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { groupProjects, machinesOf, preferredPath } from "@/lib/projectMachines";
import { splitMachinePath } from "@/lib/paths";
import { serverName } from "@/lib/servers";
import { qualify, readablePath, serverOfPath } from "@/lib/transport";
import type { Project, ServerInfo, SessionIndexItem, SessionStatus } from "@/types/events";
import "../App.css";

// The real sidebar and composer picker over one machine's worth of project
// records per server (#26). Grouping is the shipping `groupProjects`; only
// the records, servers and wake are faked. `remote` is what a server with the
// field reports, null what an older one or a folder with no origin reports.

const ADE = "github.com/carbonhq-labs/ade";
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

const record = (server: string, path: string, name: string, remote: string | null, extra: Partial<Project> = {}): Project => ({
  path: qualify(path, server), name, remote, folders: [], icon: "code", color: null,
  pinned: false, space: null, lastSelected: "", ...extra,
});

const RECORDS: Project[] = [
  record("local", "/Users/matthieu/carbon/ade", "ade", ADE, { color: "blue", pinned: true }),
  // niisan's server canonicalizes with Rust's `\\?\` prefix; the picker and
  // hover card must read it without.
  record("niisan", "\\\\?\\C:\\Users\\Mengde\\carbon\\ade", "ade", ADE),
  record("boat", "/home/matthieu/carbon/ade", "ade", ADE),
  record("boat2", "/Users/matthieu/code/ade", "ade", ADE),
  record("local", "/Users/matthieu/carbon/site", "site", "github.com/carbonhq-labs/site", { icon: "globe" }),
  record("niisan", "C:\\Users\\Mengde\\code\\site", "site", "github.com/mengde/site", { icon: "globe" }),
  record("local", "/Users/matthieu/notes", "notes", null, { icon: "lightbulb" }),
  record("boat", "/home/matthieu/notes", "notes", null, { icon: "lightbulb" }),
];

const server = (id: string, name: string, status: ServerInfo["status"]): ServerInfo => ({
  id, name, named: true, url: `ws://${id}.local:7318`, ssh: null, on: true, status,
  stage: null, error: null, fix: null, release: null, beta: false, latest: null,
  restarting: false, wake: status === "connected" ? null : `ssh ${id} carbon server start`,
});

let servers = [server("niisan", "niisan", "connected"), server("boat", "boat", "disconnected"), server("boat2", "boat2", "disconnected")];
const announce = () => void emit("servers_changed", servers);
const setStatus = (id: string, status: ServerInfo["status"]) => {
  servers = servers.map((s) => s.id === id ? { ...s, status } : s);
  announce();
};

mockIPC(async (cmd, args) => {
  const a = (args ?? {}) as { server?: string; cmd?: string };
  const name = cmd === "server_invoke" ? a.cmd : cmd;
  if (name === "list_servers") return servers;
  if (name === "wake_server" && a.server) {
    setStatus(a.server, "waking");
    window.setTimeout(() => setStatus(a.server!, "connected"), 1200);
    return null;
  }
  if (name === "search_files" || name === "agent_availability") return [];
  return null;
}, { shouldMockEvents: true });

let n = 0;
const chat = (title: string, project: Project, minutes: number, extra: Partial<SessionIndexItem> = {}): SessionIndexItem =>
  ({
    sessionId: `s${++n}`, title, projectPath: project.path, cwd: project.path,
    modified: ago(minutes), created: ago(minutes + 30), status: "idle", archived: false,
    pinned: false, aside: false, parentSessionId: null, harness: "claude_code", ...extra,
  }) as SessionIndexItem;

const [mac, niisan, boat, , siteMac, siteNiisan, notesMac, notesBoat] = RECORDS;
const ITEMS: SessionIndexItem[] = [
  chat("Group projects by git remote", mac, 2),
  chat("Strip the verbatim prefix on Windows", niisan, 6),
  chat("Review the sidebar fold", mac, 25),
  chat("Run the Windows test suite", niisan, 45),
  chat("Nightly build check", boat, 30),
  chat("Profile the release bundle", boat, 35),
  chat("Update changelog", mac, 600),
  chat("Fix the pricing table", siteMac, 15),
  chat("Port the blog theme", siteNiisan, 70),
  chat("Weekly notes", notesMac, 120),
  chat("Reading list", notesBoat, 400),
];
const STATUS: { [id: string]: SessionStatus } = { s1: "in_progress", s2: "in_progress", s5: "completed" };

const CASES = [
  ["ade", "One project on four machines: equal remotes. The niisan record carries \\\\?\\ and reads without it."],
  ["boat asleep", "Its two chats stay listed and fade. Wake it from the picker to watch them come back."],
  ["site", "Same name, different remotes: two projects, the second marked -niisan."],
  ["notes", "No remote on either machine: merged by name, as today."],
] as const;

// What the composer remembers as the last machine used for ade.
const LAST_USED = [["None", null], ["niisan", niisan.path], ["boat", boat.path]] as const;

function ProjectRemotesDemo() {
  const threads = useThreadView("Projects", "demo.projects");
  const [selected, setSelected] = useState<string | null>(null);
  const [lastUsed, setLastUsed] = useState<string | null>(null);
  const PROJECTS = useMemo(() => groupProjects(RECORDS, lastUsed ? [lastUsed] : []), [lastUsed]);
  const [value, setValue] = useState<string | null>(() => preferredPath(groupProjects(RECORDS)[0]));
  const picked = PROJECTS.flatMap(machinesOf).find((p) => p.path === value);

  return (
    <TooltipProvider>
      <DemoThemeBar />
      <div className="flex gap-6 p-3 text-ui">
        <div className="flex h-[760px] shrink-0 rounded-xl border border-border">
          <Sidebar threads={threads}
            items={ITEMS.filter(i => matchesThread(threads.filter, i, STATUS[i.sessionId] ?? i.status, false))}
            search="" onSearchChange={() => {}} searchOpen={false} onSearchOpenChange={() => {}}
            statusBySession={STATUS} askingSessions={new Set()} prFor={() => undefined}
            selectedSessionId={selected} collapsed={false} onSelect={setSelected} groups={[]}
            onDropSession={() => {}} onNewSession={() => {}}
            drafts={[]} draftsShown={false} onToggleDrafts={() => {}} openDraftId={null}
            onOpenDraft={() => {}} onDeleteDraft={() => {}} onSetFlags={async () => {}}
            onFork={async () => {}} onDelete={async () => {}} onDetach={async () => {}} onMarkUnread={() => {}}
            archivedShown={false} archivedRequested={false} onToggleArchived={() => {}}
            projects={PROJECTS} space={null} profiles={[]} profileAppearances={{}} onProfileChange={() => {}}
            onNewSessionInProject={setValue} onUpdateProject={async () => {}} onMoveProject={() => {}}
            onSetProjectPinned={() => {}} onRemoveProject={() => {}} onArchiveChats={() => {}}
            updateStatus={null} updateManual="idle"
          />
        </div>
        <div className="flex max-w-[560px] min-w-0 flex-col gap-4">
          <div>
            <strong>One project across machines, by git remote</strong>
            <ul className="mt-2 flex flex-col gap-1 text-muted-foreground">
              {CASES.map(([name, text]) => <li key={name}><span className="text-foreground">{name}</span> · {text}</li>)}
            </ul>
          </div>
          <section className="flex flex-col gap-2">
            <strong>New task, ade</strong>
            <div data-composer-toolbar className="flex w-fit items-center rounded-xl border border-border bg-card p-1">
              <ProjectSelector projects={PROJECTS} value={value} onSelect={setValue} onAttached={() => {}} />
            </div>
            <p className="text-muted-foreground">
              Runs in <span className="text-foreground">{picked ? readablePath(picked.path) : "—"}</span> on {serverName(serverOfPath(value ?? ""))}.
              It opens on the machine last used for ade, or on This Mac when there is none. boat and boat2 are asleep
              and wake on start.
            </p>
            <div className="flex items-center gap-2 text-muted-foreground" role="group" aria-label="Last used for ade">
              Last used for ade:
              {LAST_USED.map(([label, path]) => (
                <button key={label} type="button" aria-pressed={lastUsed === path}
                  className="rounded-md border border-border px-2 py-0.5 aria-pressed:bg-muted aria-pressed:text-foreground"
                  onClick={() => {
                    setLastUsed(path);
                    setValue(preferredPath(groupProjects(RECORDS, path ? [path] : [])[0]));
                  }}>{label}</button>
              ))}
            </div>
          </section>
          <section className="flex flex-col gap-2">
            <strong>What each server reports</strong>
            <table className="w-full table-fixed text-left text-xs">
              <thead className="text-muted-foreground"><tr><th className="w-14">Server</th><th className="w-12">Name</th><th>Path</th><th>remote</th></tr></thead>
              <tbody>
                {RECORDS.map((r) => (
                  <tr key={r.path} className="align-top">
                    <td className="py-0.5">{serverName(serverOfPath(r.path))}</td>
                    <td>{r.name}</td>
                    <td className="break-all pr-2 font-mono">{splitMachinePath(r.path).path}</td>
                    <td className="break-all font-mono">{r.remote ?? "null"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>
      </div>
    </TooltipProvider>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<React.StrictMode><ProjectRemotesDemo /></React.StrictMode>);
