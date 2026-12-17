import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, ChevronDown, ChevronRight, ListFilter, Plus, Search, SlidersHorizontal, UserRoundPen, X } from "lucide-react";
import { createPortal } from "react-dom";
import type { PreviewAutomationsProps } from "@/components/WorkspacePreview";
import TabStrip from "@/components/layout/TabStrip";
import { ItemTab } from "@/components/layout/ViewTabs";
import type { Draft, Run } from "@/components/automations/types";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { invoke } from "@/lib/transport";
import { Editor } from "./Editor";
import { IconButton, Mark } from "./Controls";
import { matches, recipe, sources, templates, when, type Entry, type Filters, type Recipe, type View } from "./recipes";
import "./automations.css";

const views: View[] = ["My automations", "All automations", "Scheduled"];
const initial: Filters = { view: views[0], query: "" };
type Inventory = { automations: Entry[]; runs: Run[] };

export default function WorkspaceAutomations({ projects, prefill, onPrefillDone, onSession, scoped, server, viewsHost, alignX }: PreviewAutomationsProps) {
  const [inventory, setInventory] = useState<Inventory>();
  const [filters, setFilters] = useState(initial);
  const [search, setSearch] = useState(false);
  const [details, setDetails] = useState(true);
  const [library, setLibrary] = useState(true);
  const [sorted, setSorted] = useState(false);
  const [editor, setEditor] = useState<{ spec: Recipe; id?: string }>();
  const [selected, setSelected] = useState<string>();
  const [deleting, setDeleting] = useState<Entry>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => setInventory(await invoke<Inventory>("list_automations", {}, server)), [server]);
  useEffect(() => { void refresh().catch(e => setError(String(e))); }, [refresh]);
  useEffect(() => {
    if (!prefill) return;
    let active = true;
    void invoke<Draft>("draft_automation", { sessionId: prefill.sessionId }, server).then(draft => {
      if (active) setEditor({ spec: { ...recipe(prefill.spec.project ?? ""), ...prefill.spec, prompt: draft.prompt || draft.firstPrompt } });
    }).catch(e => { if (active) setError(String(e)); });
    return () => { active = false; };
  }, [prefill, server]);
  function close() {
    setEditor(undefined);
    setError("");
    onPrefillDone?.();
  }
  async function action(command: string, args: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const id = await invoke<string>(command, args, server);
      await refresh();
      if (command === "save_automation") {
        setSelected(id);
        setFilters({ ...initial, view: editor?.id ? "All automations" : "My automations" });
        setSearch(false);
        close();
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  const page = useRef<HTMLDivElement>(null);
  const create = () => setEditor({ spec: recipe(projects[0]?.path ?? "") });
  const tab = viewsHost && createPortal(
    <TabStrip alignX={alignX} label="Automation views">
      <ItemTab active icon={<Mark source="Schedule" />} label={!editor ? "Automations" : editor.id ? "Edit automation" : "New automation"}
        onPick={() => page.current?.querySelector(".scrollbar-overlay")?.scrollTo(0, 0)} onClose={editor ? close : undefined} />
      {!editor && <IconButton label="Create from scratch" onClick={create}><Plus className="size-3.5" /></IconButton>}
    </TabStrip>, viewsHost);
  if (editor) return <div ref={page} className="contents">{tab}<Editor initial={editor.spec} editing={!!editor.id} projects={projects} onClose={close} error={error}
    onSave={spec => void action("save_automation", { spec, id: editor.id })} /></div>;
  const patch = (values: Partial<Filters>) => setFilters(prev => ({ ...prev, ...values }));
  const projectName = (path: string) => projects.find(p => p.path === path)?.name ?? path;
  const entries = inventory?.automations.filter(entry =>
    (!scoped || projects.some(p => p.path === entry.spec.project)) && matches(entry, filters)) ?? [];
  if (sorted) entries.sort((a, b) => a.spec.name.localeCompare(b.spec.name));
  const shown = templates.filter(t => [t.name, t.description, t.source].join(" ").toLowerCase().includes(filters.query.trim().toLowerCase()));
  const groups = [
    { key: "source", name: "Trigger", options: sources },
    { key: "project", name: "Project", options: projects.map(p => p.path) },
    { key: "status", name: "Status", options: ["Active", "Paused"] },
  ] as const;
  const hideSearch = () => { setSearch(false); patch({ query: "" }); };
  return <div ref={page} className="contents">{tab}<main className="auto-page" aria-label="Automations">
    <header>
      <h1 className="mr-auto">Automations</h1>
      {search && <input type="search" aria-label="Search automations" autoFocus className="auto-search"
        placeholder="Search automations and templates" value={filters.query} onChange={e => patch({ query: e.target.value })}
        onKeyDown={e => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); hideSearch(); } }} />}
      <IconButton label={search ? "Close search" : "Search automations"} onClick={search ? hideSearch : () => setSearch(true)}>
        {search ? <X /> : <Search />}
      </IconButton>
      <IconButton label="New automation" onClick={create}><Plus /></IconButton>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-overlay p-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {views.map(view => <button key={view} className="auto-pill" aria-pressed={filters.view === view}
          onClick={() => patch({ view })}>{view}</button>)}
        <div className="ml-auto flex gap-1.5">
          <DropdownMenu>
            <DropdownMenuTrigger className="auto-pill" aria-label="Filter automations"><ListFilter /></DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="workspace-menu w-44">
              <DropdownMenuLabel>Filter by</DropdownMenuLabel>
              {groups.map(({ name, key, options }) => <DropdownMenuSub key={key}>
                <DropdownMenuSubTrigger>{name}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="workspace-menu w-44">
                  {options.map(option => <DropdownMenuCheckboxItem key={option} checked={filters[key] === option}
                    onCheckedChange={on => patch({ [key]: on ? option : undefined })}>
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
      {error && <p role="alert" className="p-4 text-destructive">{error}</p>}
      {!entries.length && !error && <p className="grid h-40 place-items-center text-muted-foreground">
        {!inventory ? "Loading automations…" : filters.view === "All automations" && !filters.query && !groups.some(g => filters[g.key]) ?
          "No automations yet" : "No automations match these filters"}
      </p>}
      {entries.length > 0 && <div className="my-4 grid gap-0.5">
        {entries.map(entry => {
          const { id, spec, enabled } = entry;
          const open = selected === id;
          const history = inventory!.runs.filter(r => r.automationId === id).reverse();
          return <section key={id} className="min-w-0">
            <button className="auto-row" aria-expanded={open} onClick={() => setSelected(open ? undefined : id)}>
              {open ? <ChevronDown /> : <ChevronRight />}<Mark source={spec.triggers[0].source} />
              <strong>{spec.name}</strong><span className="truncate text-muted-foreground">{projectName(spec.project)} · {spec.triggers.map(when).join(" or ")}</span>
              <span className="auto-badge ml-auto">{enabled ? "Active" : "Paused"}</span>
            </button>
            {open && <div className="auto-surface mx-2 mb-2 grid gap-3 p-4">
              <p className="text-muted-foreground">{projectName(spec.project)} · Created by {entry.creator} · Assigned to {spec.assignee === "Me" ? "you" : spec.assignee}</p>
              <p className="max-w-3xl whitespace-pre-wrap wrap-anywhere">{spec.prompt}</p>
              <div className="flex flex-wrap gap-1.5">
                {spec.triggers.map((t, index) => <button key={index} className="auto-pill" disabled={busy || !enabled}
                  onClick={() => void action("run_automation", { id, index })}><Mark source={t.source} />
                  {t.source === "Schedule" ? "Run now" : "Simulate " + t.source}{spec.triggers.length > 1 && " · " + (index + 1)}</button>)}
                <button className="auto-pill" onClick={() => setEditor(entry)}>Edit</button>
                <button className="auto-pill" disabled={busy} onClick={() => void action("enable_automation", { id, enabled: !enabled })}>{enabled ? "Pause" : "Resume"}</button>
                <Button size="sm" variant="ghost" className="rounded-full text-muted-foreground" onClick={() => setDeleting(entry)}>Delete</Button>
              </div>
              <h2 className="border-t border-foreground/10 pt-3">Run history</h2>
              {!history.length && <p className="text-muted-foreground">Runs will appear here.</p>}
              {history.map(run => <div key={run.id} className="flex flex-wrap items-center gap-2">
                <span className="text-(--accent-add)">Succeeded</span>{run.detail} · {new Date(run.at).toLocaleString()}
                {run.sessionId && <Button size="sm" variant="ghost" className="rounded-full" onClick={() => onSession(run.sessionId!, server)}>Open thread <ArrowUpRight /></Button>}
              </div>)}
            </div>}
          </section>;
        })}
      </div>}
      {library && shown.length > 0 && <section>
        <h3 className="auto-section">Templates <span className="text-muted-foreground">{shown.length}</span></h3>
        {shown.map(t => <button key={t.name} disabled={t.source === "Sentry"} className="auto-row auto-template"
          onClick={() => setEditor({ spec: recipe(projects[0]?.path ?? "", t) })}>
          <Mark source={t.source} /><strong>{t.name}</strong>
          {details && <span className="truncate text-muted-foreground">{t.description}</span>}
          <span className="auto-badge ml-auto"><Mark source={t.source} />{t.source}</span>
          {t.source === "Sentry" && <span className="auto-badge">Coming soon</span>}
        </button>)}
      </section>}
    </div>
    <AlertDialog open={!!deleting} onOpenChange={open => { if (!open) setDeleting(undefined); }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>Delete {deleting?.spec.name}?</AlertDialogTitle>
        <AlertDialogDescription>This removes the automation and its run history. Its threads stay in the workspace.</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction destructive onClick={() => void action("delete_automation", { id: deleting?.id })}>Delete automation</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </main></div>;
}
