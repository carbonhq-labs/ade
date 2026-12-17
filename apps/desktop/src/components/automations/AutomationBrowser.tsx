import { useState, type ReactNode, type RefObject } from "react";
import { ListFilter, Plus, Search, SlidersHorizontal, UserRoundPen, X } from "lucide-react";
import { sources, templates, type Filters, type Template, type View } from "./templates";
import { createPortal } from "react-dom";
import TabStrip from "@/components/layout/TabStrip";
import { ItemTab } from "@/components/layout/ViewTabs";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IconButton, Mark } from "./Controls";
import "./automations.css";

export function AutomationTab({ viewsHost, alignX, page, title, create, close }: {
  viewsHost: HTMLDivElement | null;
  alignX: number;
  page: RefObject<HTMLDivElement | null>;
  title: string;
  create?: () => void;
  close?: () => void;
}) {
  return viewsHost && createPortal(
    <TabStrip alignX={alignX} label="Automation views">
      <ItemTab active icon={<Mark source="Schedule" />} label={title}
        onPick={() => page.current?.scrollTo(0, 0)} onClose={close} />
      {create && <IconButton label="Create from scratch" onClick={create}><Plus className="size-3.5" /></IconButton>}
    </TabStrip>, viewsHost);
}

export function useAutomationBrowser(view: View) {
  const [filters, setFilters] = useState<Filters>({ view, query: "" });
  const [search, setSearch] = useState(false);
  const [sorted, setSorted] = useState(false);
  const [details, setDetails] = useState(true);
  const [library, setLibrary] = useState(true);
  return { details, setDetails, library, setLibrary, filters, setFilters, search, setSearch, sorted, setSorted };
}

export function AutomationBrowser({ page, state, projects, personal, create, choose, available, actions, children }: {
  page: RefObject<HTMLDivElement | null>;
  state: ReturnType<typeof useAutomationBrowser>;
  projects: { name: string; path: string }[];
  personal?: boolean;
  create: () => void;
  choose: (template: Template) => void;
  available: (template: Template) => boolean;
  actions?: ReactNode;
  children: ReactNode;
}) {
  const { details, setDetails, library, setLibrary, filters, setFilters, search, setSearch, sorted, setSorted } = state;
  const views: View[] = personal ? ["My automations", "All automations", "Scheduled"] : ["All automations", "Scheduled", "Board"];
  const patch = (values: Partial<Filters>) => setFilters(prev => ({ ...prev, ...values }));
  const projectName = (path: string) => projects.find(p => p.path === path)?.name ?? path;
  const shown = templates.filter(t => [t.name, t.description, t.source].join(" ").toLowerCase().includes(filters.query.trim().toLowerCase()));
  const groups = [
    { key: "source", name: "Trigger", options: personal ? sources : ["Schedule", "Board"] },
    { key: "project", name: "Project", options: projects.map(p => p.path) },
    { key: "status", name: "Status", options: personal ? ["Active", "Paused"] : ["Active", "Paused", "Finished"] },
  ] as const;
  const hideSearch = () => { setSearch(false); patch({ query: "" }); };
  return <main className="auto-page" aria-label="Automations">
    <header>
      <h1 className="mr-auto">Automations</h1>
      {actions}
      {search && <input type="search" aria-label="Search automations" autoFocus className="auto-search"
        placeholder="Search automations and templates" value={filters.query} onChange={e => patch({ query: e.target.value })}
        onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); hideSearch(); } }} />}
      <IconButton label={search ? "Close search" : "Search automations"} onClick={search ? hideSearch : () => setSearch(true)}>
        {search ? <X /> : <Search />}
      </IconButton>
      <IconButton label="New automation" onClick={create}><Plus /></IconButton>
    </header>
    <div ref={page} className="min-h-0 flex-1 overflow-y-auto scrollbar-overlay p-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {views.map(view => <button key={view} className="auto-pill" aria-pressed={filters.view === view}
          onClick={() => patch({ view, source: personal ? filters.source : undefined })}>{view}</button>)}
        <div className="ml-auto flex gap-1.5">
          <DropdownMenu>
            <DropdownMenuTrigger className="auto-pill" aria-label="Filter automations"><ListFilter /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="workspace-menu w-44">
              <DropdownMenuLabel>Filter by</DropdownMenuLabel>
              {groups.map(({ name, key, options }) => <DropdownMenuSub key={key}>
                <DropdownMenuSubTrigger>{name}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="workspace-menu w-44">
                  {options.map(option => <DropdownMenuCheckboxItem key={option} checked={filters[key] === option}
                    onCheckedChange={on => patch({ [key]: on ? option : undefined, view: key === "source" && !personal ? "All automations" : filters.view })}>
                    {key === "project" ? projectName(option) : option}
                  </DropdownMenuCheckboxItem>)}
                </DropdownMenuSubContent>
              </DropdownMenuSub>)}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setFilters({ view: "All automations", query: "" })}>Clear filters</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger className="auto-pill" aria-label="Display options"><SlidersHorizontal /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="workspace-menu w-52">
              <DropdownMenuCheckboxItem checked={details} onCheckedChange={setDetails}>Show descriptions</DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem checked={library} onCheckedChange={setLibrary}>Show templates</DropdownMenuCheckboxItem>
              <DropdownMenuCheckboxItem checked={sorted} onCheckedChange={setSorted}>Sort by name</DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5 empty:hidden">
        {filters.view === "My automations" && <button className="auto-filter" aria-label="Remove creator filter" onClick={() => patch({ view: "All automations" })}>
          <UserRoundPen /> Creator <span>is</span> Me <X />
        </button>}
        {groups.map(({ key, name }) => filters[key] && <button className="auto-filter" key={key} aria-label={"Remove " + name + " filter"}
          onClick={() => patch({ [key]: undefined })}>{name} <span>is</span> {key === "project" ? projectName(filters[key]) : filters[key]} <X /></button>)}
      </div>
      {children}
      {library && shown.length > 0 && <section>
        <h3 className="auto-section">Templates <span className="text-muted-foreground">{shown.length}</span></h3>
        {shown.map(t => <button key={t.name} disabled={!available(t)} className="auto-row auto-template"
          onClick={() => choose(t)}>
          <Mark source={t.source} /><strong>{t.name}</strong>
          {details && <span className="truncate text-muted-foreground">{t.description}</span>}
          <span className="auto-badge ml-auto"><Mark source={t.source} />{t.source}</span>
          {!available(t) && <span className="auto-badge">{t.source === "Sentry" ? "Coming soon" : "Unavailable"}</span>}
        </button>)}
      </section>}
    </div>
  </main>;
}
