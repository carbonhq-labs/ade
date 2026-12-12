"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight, CircleDot, ExternalLink, Flag, MinusCircle, Play, RefreshCw, Search } from "lucide-react";

import { IssuePriorityIcon, IssueStateIcon } from "@/components/app/Issue";
import { Keys } from "@/components/app/Sidebar";
import { ItemTab, AddTab } from "@/components/app/Tabs";
import { cx } from "@/components/app/Window";
import { GitHubGlyph } from "@/components/GitHubGlyph";
import { LinearGlyph } from "@/components/LinearGlyph";
import { FeatureWindow, type Navigate } from "./FeatureWindow";

type State = "started" | "unstarted" | "completed";
type Issue = {
  id: string; title: string; state: State; priority: 1 | 2 | 3; labels: [string, string][]; project?: string;
  date: string; mine: boolean; blockedBy?: string[]; blocking?: string[]; body: string; source: "linear" | "github";
};

const ISSUES: Issue[] = [
  { id: "CBN-412", title: "Fix the login redirect loop after a session expires", state: "started", priority: 3, source: "linear",
    labels: [["Bug", "#eb5757"], ["Auth", "#4ea7fc"]], project: "Accounts", date: "Dec 9", mine: true, blocking: ["CBN-418"],
    body: "An expired session sends the browser between /login and /app until the tab is closed. Clear the stale cookie before the redirect." },
  { id: "CBN-397", title: "Paste images into the composer", state: "started", priority: 2, source: "linear",
    labels: [["Composer", "#4cb782"], ["Feature", "#bb87fc"]], date: "Dec 8", mine: true,
    body: "A pasted image should attach the way a dropped one does, with a thumbnail and a remove button." },
  { id: "carbonhq-labs/ade#391", title: "Docs 404 after the last deploy", state: "started", priority: 2, source: "github",
    labels: [["docs", "#4ea7fc"]], date: "Dec 8", mine: false,
    body: "carbonhq.sh/docs/getting-started answers 404 since the rewrite moved. The Cloudflare copy serves it fine." },
  { id: "CBN-418", title: "Remember the last project per profile", state: "unstarted", priority: 2, source: "linear",
    labels: [["Feature", "#bb87fc"]], project: "Accounts", date: "Dec 7", mine: true, blockedBy: ["CBN-412"],
    body: "Switching profile should open the project last used in it, not the global one." },
  { id: "CBN-405", title: "Group crew members by status in the summary", state: "unstarted", priority: 1, source: "linear",
    labels: [["Crew", "#f2994a"]], date: "Dec 6", mine: false,
    body: "Waiting first, then running, then done, so a question never sits under a finished row." },
  { id: "CBN-380", title: "Show token use per subagent", state: "completed", priority: 1, source: "linear",
    labels: [["Crew", "#f2994a"]], date: "Dec 2", mine: true, body: "Each lane in the subagent card reads its tokens once it finishes." },
];

const GROUPS: { state: State; label: string }[] = [
  { state: "started", label: "In Progress" }, { state: "unstarted", label: "Backlog" }, { state: "completed", label: "Done" },
];

/// Issues: Linear and GitHub in one list, grouped by status, with the opened one beside it.
export function IssuesFeature({ onNavigate }: { onNavigate: Navigate }) {
  const [scope, setScope] = useState<"Assigned to me" | "All">("All");
  const [folded, setFolded] = useState<State[]>(["completed"]);
  const [open, setOpen] = useState<Issue>(ISSUES[0]);
  const [query, setQuery] = useState("");
  const [started, setStarted] = useState<string[]>([]);
  const shown = ISSUES.filter((issue) => (scope === "All" || issue.mine) && issue.title.toLowerCase().includes(query.toLowerCase()));
  const fold = (state: State) => setFolded((list) => list.includes(state) ? list.filter((item) => item !== state) : [...list, state]);
  const byId = (id: string) => ISSUES.find((issue) => issue.id === id)!;

  return (
    <FeatureWindow place="issues" onNavigate={onNavigate}
      tabs={<><ItemTab icon={<CircleDot className="size-3.5 shrink-0 text-muted-foreground" />} label="Issues" active /><AddTab /></>}
      main={
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden px-3 pt-3">
          <div className="mb-2 flex items-center gap-1.5">
            <span className="flex items-center gap-0.5 rounded-md bg-muted/40 p-0.5">
              <span className="grid size-6 place-items-center rounded bg-sidebar-accent"><LinearGlyph className="size-3.5" /></span>
              <span className="grid size-6 place-items-center text-muted-foreground"><GitHubGlyph className="size-3.5" /></span>
            </span>
            {(["All", "Assigned to me"] as const).map((name) => (
              <button key={name} type="button" aria-pressed={scope === name} onClick={() => setScope(name)}
                className={cx("h-7 rounded-md px-2.5 text-ui", scope === name ? "bg-sidebar-accent text-foreground" : "text-muted-foreground hover:text-foreground")}>{name}</button>
            ))}
            <RefreshCw className="ml-auto size-3.5 text-muted-foreground" />
          </div>
          <label className="mb-2 flex h-8 items-center gap-2 px-1 text-ui text-muted-foreground">
            <Search className="size-3.5" />
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search issues" className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground" />
            <Keys caps={["⌘", "Shift", "F"]} />
          </label>
          <div className="flex flex-col gap-1">
            {GROUPS.map(({ state, label }) => {
              const rows = shown.filter((issue) => issue.state === state);
              const closed = folded.includes(state);
              const Chevron = closed ? ChevronRight : ChevronDown;
              return (
                <div key={state}>
                  <button type="button" aria-expanded={!closed} onClick={() => fold(state)} className="flex h-9 w-full items-center gap-2 rounded-md bg-muted/30 px-3 text-ui hover:bg-muted/50">
                    <Chevron className="size-3 text-muted-foreground" /><IssueStateIcon kind={state} />{label}<span className="text-muted-foreground">{rows.length}</span>
                  </button>
                  {!closed && rows.map((issue) => (
                    <button key={issue.id} type="button" aria-current={open.id === issue.id || undefined} onClick={() => setOpen(issue)}
                      className={cx("flex h-11 w-full items-center gap-3 rounded-md px-3 pl-8 text-left text-ui hover:bg-sidebar-accent/50", open.id === issue.id && "bg-sidebar-accent/70")}>
                      <IssuePriorityIcon level={issue.priority} />
                      <span className="w-40 shrink-0 truncate text-muted-foreground">{issue.id}</span>
                      <IssueStateIcon kind={issue.state} />
                      <span className="min-w-0 flex-1 truncate">{issue.title}</span>
                      {issue.labels.map(([name, color]) => <Chip key={name} color={color}>{name}</Chip>)}
                      {issue.blockedBy && <span className="flex h-6 items-center gap-1 rounded-full border border-border px-2 text-muted-foreground"><MinusCircle className="size-3 text-[#eb5757]" />{issue.blockedBy.length}</span>}
                      <span className="w-14 shrink-0 text-right text-muted-foreground">{issue.date}</span>
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        </section>
      }
      panelWidth={420}
      panelBar={<>
        <ItemTab icon={open.source === "github" ? <GitHubGlyph className="size-3.5 shrink-0" /> : <LinearGlyph className="size-3.5 shrink-0" />} label={open.id.replace("carbonhq-labs/ade", "")} active fixed />
      </>}
      panel={
        <aside aria-label="Opened issue" className="flex w-[420px] flex-col gap-4 overflow-hidden p-4 text-ui">
          <div className="flex items-start gap-2">
            <IssueStateIcon kind={open.state} className="mt-0.5" />
            <h3 className="min-w-0 flex-1 text-sm font-medium leading-snug">{open.title}</h3>
            <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" />
          </div>
          <p className="text-muted-foreground">{[open.project, open.id, `Updated ${open.date}`].filter(Boolean).join(" · ")}</p>
          <div className="flex flex-wrap gap-1.5">{open.labels.map(([name, color]) => <Chip key={name} color={color}>{name}</Chip>)}</div>
          {open.blockedBy && <Relation label="Blocked by" icon={<MinusCircle className="size-3.5 text-[#eb5757]" />} ids={open.blockedBy} onOpen={(id) => setOpen(byId(id))} />}
          {open.blocking && <Relation label="Blocking" icon={<Flag className="size-3.5 text-muted-foreground" />} ids={open.blocking} onOpen={(id) => setOpen(byId(id))} />}
          <p className="leading-relaxed text-foreground/85">{open.body}</p>
          {started.includes(open.id) ? (
            <div className="rounded-xl border border-border bg-composer px-3 py-2.5 text-muted-foreground">
              <span className="mr-1.5 rounded bg-accent-mention/15 px-1 text-accent-mention">#{open.id.replace("carbonhq-labs/ade", "")}</span>
              Pick a project and send to start the task.
            </div>
          ) : (
            <button type="button" onClick={() => setStarted((list) => [...list, open.id])}
              className="flex h-8 w-fit items-center gap-1.5 rounded-lg bg-primary px-3 font-medium text-primary-foreground shadow-sm">
              <Play className="size-3.5" />Work on it
            </button>
          )}
        </aside>
      }
    />
  );
}

function Chip({ color, children }: { color: string; children: string }) {
  return (
    <span className="flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-border px-2 text-ui text-foreground/85">
      <span className="size-2 rounded-full" style={{ background: color }} />{children}
    </span>
  );
}

function Relation({ label, icon, ids, onOpen }: { label: string; icon: React.ReactNode; ids: string[]; onOpen: (id: string) => void }) {
  return (
    <div>
      <div className="mb-1 flex items-center gap-1.5 text-muted-foreground">{icon}{label}</div>
      {ids.map((id) => {
        const issue = ISSUES.find((item) => item.id === id)!;
        return (
          <button key={id} type="button" onClick={() => onOpen(id)} className="flex h-7 w-full items-center gap-2 rounded-md px-1 text-left hover:bg-accent">
            <IssueStateIcon kind={issue.state} /><span className="text-muted-foreground">{id}</span><span className="truncate">{issue.title}</span>
          </button>
        );
      })}
    </div>
  );
}
