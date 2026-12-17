import { useState, type ReactNode } from "react";
import { Check, ListFilter, Search, SlidersHorizontal, ChevronRight, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { RowAge } from "@/components/sidebar/ThreadContent";
import type { Project, SessionIndexItem as Thread } from "@/types/events";
import { ThreadActivity } from "./ThreadActivity";
import { OwnerAvatar } from "./SessionCard";

export const iconButton = (label: string, icon: ReactNode, onClick: () => void, disabled = false) =>
  <Tooltip><TooltipTrigger asChild>
    <Button size="icon-xs" variant="ghost" aria-label={label} disabled={disabled} className="rounded-full text-muted-foreground hover:text-foreground"
      onClick={onClick}>{icon}</Button>
  </TooltipTrigger><TooltipContent side="bottom">{label}</TooltipContent></Tooltip>;

export function ThreadList({ detail, threads, projects, busy, stopped, locked, searchText, select, start, startLabel, preview, meta, actions }: {
  detail?: ReactNode;
  threads: Thread[];
  projects: Project[];
  busy: (thread: Thread) => boolean;
  stopped?: (thread: Thread) => boolean;
  locked?: (thread: Thread) => boolean;
  searchText: (thread: Thread) => string;
  select: (thread: Thread) => void;
  start: () => void;
  startLabel?: string;
  preview: (id: string) => ReactNode;
  meta: (thread: Thread) => ReactNode;
  actions: (thread: Thread) => ReactNode;
}) {
  const [filter, setFilter] = useState("All");
  const [project, setProject] = useState("");
  const [query, setQuery] = useState<string>();
  const [compact, setCompact] = useState(false);
  const [folded, setFolded] = useState<string[]>([]);
  if (detail) return <>{detail}</>;
  const term = query?.trim().toLowerCase();
  const matches = threads.filter(t => (!project || t.projectPath === project) &&
    (!term || [t.title, searchText(t)]
      .join(" ").toLowerCase().includes(term)));
  const groups = ["Working", "Ready", "Stopped"].map(name => ({
    name, items: matches.filter(t => (busy(t) ? "Working" : stopped?.(t) ? "Stopped" : "Ready") === name),
  })).filter(group => group.items.length);
  const selected = groups.some(g => g.name === filter) ? filter : "All";
  function row(thread: Thread) {
    const { sessionId: id, title } = thread;
    return <div key={id} className="managed-row group/managed relative flex items-center rounded-md transition-colors duration-100 hover:bg-foreground/5 focus-within:bg-foreground/5">
      <Tooltip>
        <TooltipTrigger asChild>
          <button className={`flex min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-md px-2 text-left ${compact ? "h-8" : "h-11"}`}
            onClick={() => select(thread)}>
            <span className="flex h-5 w-full items-center gap-2">
              <OwnerAvatar />
              <span className="managed-title thread-fade min-w-0 flex-1 text-ui leading-5">{title}</span>
              <span className="w-14 shrink-0 text-right text-xs group-hover/managed:hidden group-focus-within/managed:hidden">
                {busy(thread) ? <ThreadActivity sessionId={id} label="Working" /> : <RowAge iso={thread.modified} />}
              </span>
            </span>
            {!compact && <span className="thread-fade flex h-4 w-full items-center gap-1.5 pl-6 text-xs leading-4">
              {meta(thread)}
            </span>}
          </button>
        </TooltipTrigger>
        <TooltipContent side="left" align="start" sideOffset={8} collisionPadding={6}
          className="max-w-none rounded-2xl border-0 bg-transparent p-0 shadow-none">
          {preview(id)}
        </TooltipContent>
      </Tooltip>
      {!locked?.(thread) && <div role="group" aria-label={title} className="hidden shrink-0 items-center pr-2 group-hover/managed:flex group-focus-within/managed:flex [&_svg]:size-4! [&_svg]:stroke-[1.75]">
        {actions(thread)}
      </div>}
    </div>;
  }
  return <div className="managed-list flex min-h-0 flex-1 flex-col px-2">
    <div className="flex min-h-11 flex-wrap items-center gap-1 py-1">
      <div className="mr-auto flex flex-wrap gap-1">
        {[{ name: "All", items: matches }, ...groups].map(({ name, items }) =>
          <Button key={name} size="sm" variant="ghost" aria-pressed={selected === name} onClick={() => setFilter(name)}
            className="h-7 gap-1 rounded-lg px-2 text-xs text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground">
            {name}<span className="opacity-60">{items.length}</span>
          </Button>)}
      </div>
      {iconButton("Search threads", <Search />, () => setQuery(query === undefined ? "" : undefined))}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button size="icon-xs" variant="ghost" aria-label="Filter by project"
          className={project ? "bg-muted" : "text-muted-foreground"}><ListFilter /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setProject("")}>All projects{!project && <Check className="ml-auto" />}</DropdownMenuItem>
          {projects.map(p => <DropdownMenuItem key={p.path} onSelect={() => setProject(p.path)}>
            {p.name}{project === p.path && <Check className="ml-auto" />}</DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
      {iconButton(compact ? "Show details" : "Compact rows", <SlidersHorizontal />, () => setCompact(!compact))}
      {iconButton(startLabel ?? "Start thread", <Plus />, start)}
    </div>
    {query !== undefined && <Input autoFocus className="mb-2 h-8 rounded-full" value={query} placeholder="Search threads…"
      onKeyDown={e => { if (e.key === "Escape") setQuery(undefined); }} onChange={e => setQuery(e.target.value)} />}
    <div className="min-h-0 overflow-auto">
      {groups.filter(g => selected === "All" || g.name === selected).map(({ name, items }) =>
        <section key={name} className="mb-2 flex flex-col gap-0.5">
          <button aria-expanded={!folded.includes(name)} onClick={() => setFolded(folded.includes(name)
            ? folded.filter(f => f !== name) : [...folded, name])}
            className="flex h-8 w-full items-center gap-2 rounded-full bg-foreground/4 px-2 text-left text-ui">
            <ChevronRight className={folded.includes(name) ? "size-3" : "size-3 rotate-90"} />
            {name}<span className="text-muted-foreground">{items.length}</span>
          </button>
          {!folded.includes(name) && items.map(row)}
        </section>)}
      {!matches.length && <div className="mt-10 text-center text-ui text-muted-foreground">
        {threads.length ? "No matching threads" : <Button variant="outline" size="sm" onClick={start}><Plus />{startLabel ?? "Start a thread"}</Button>}
      </div>}
    </div>
  </div>;
}
