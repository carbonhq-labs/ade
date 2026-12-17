import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, ChevronDown, ChevronRight } from "lucide-react";
import type { PreviewAutomationsProps } from "@/components/WorkspacePreview";
import type { Draft, Run } from "@/components/automations/types";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { invoke } from "@/lib/transport";
import { Editor } from "./Editor";
import { matches, recipe, when, type Entry, type Recipe } from "./recipes";
import type { Filters } from "@/components/automations/templates";
import { AutomationBrowser, AutomationTab, useAutomationBrowser } from "@/components/automations/AutomationBrowser";
import { Mark } from "@/components/automations/TriggerMark";
const initial: Filters = { view: "My automations", query: "" };
type Inventory = { automations: Entry[]; runs: Run[] };

export default function WorkspaceAutomations({ projects, prefill, onPrefillDone, onSession, scoped, server, viewsHost, alignX }: PreviewAutomationsProps) {
  const [inventory, setInventory] = useState<Inventory>();
  const browser = useAutomationBrowser("My automations");
  const { filters, setFilters, setSearch, sorted } = browser;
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
  const tab = <AutomationTab viewsHost={viewsHost} alignX={alignX} page={page}
    title={!editor ? "Automations" : editor.id ? "Edit automation" : "New automation"}
    close={editor ? close : undefined} create={!editor ? create : undefined}/>;
  if (editor) return <>{tab}<Editor page={page} initial={editor.spec} editing={!!editor.id} projects={projects} onClose={close} error={error}
    onSave={spec => void action("save_automation", { spec, id: editor.id })} /></>;
  const projectName = (path: string) => projects.find(p => p.path === path)?.name ?? path;
  const entries = inventory?.automations.filter(entry =>
    (!scoped || projects.some(p => p.path === entry.spec.project)) && matches(entry, filters)) ?? [];
  if (sorted) entries.sort((a, b) => a.spec.name.localeCompare(b.spec.name));
  return <>{tab}<AutomationBrowser personal state={browser} projects={projects} page={page} create={create}
    available={t => t.source !== "Sentry"} choose={t => setEditor({ spec: recipe(projects[0]?.path ?? "", t) })}>
      {error && <p role="alert" className="p-4 text-destructive">{error}</p>}
      {!entries.length && !error && <p className="grid h-40 place-items-center text-muted-foreground">
        {!inventory ? "Loading automations…" : filters.view === "All automations" && !filters.query && !filters.source && !filters.project && !filters.status ?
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
    </AutomationBrowser>
    <AlertDialog open={!!deleting} onOpenChange={open => { if (!open) setDeleting(undefined); }}>
      <AlertDialogContent><AlertDialogHeader>
        <AlertDialogTitle>Delete {deleting?.spec.name}?</AlertDialogTitle>
        <AlertDialogDescription>This removes the automation and its run history. Its threads stay in the workspace.</AlertDialogDescription>
      </AlertDialogHeader><AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction destructive onClick={() => void action("delete_automation", { id: deleting?.id })}>Delete automation</AlertDialogAction>
      </AlertDialogFooter></AlertDialogContent>
    </AlertDialog>
  </>;
}
