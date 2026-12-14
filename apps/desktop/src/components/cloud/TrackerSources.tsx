import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { invoke, LOCAL } from "@/lib/transport";
import { editIssueTabs, openIssueTab } from "@/lib/issueTabs";
import type { Issue, IssueFilters, IssueGroup, IssueQuery, IssueTracker } from "@/types/events";
import { request, type Workspace } from "@/lib/workspaceCloud";
import type { Run } from "./WorkspaceDialog";

type Source = IssueGroup & { tracker: IssueTracker };
const label = (source: Source) => (source.tracker === "github" ? "GitHub" : "Linear") + " · " + source.name;

export function TrackerSources({ w, run, refresh }: { w: Workspace; run: Run; refresh: () => Promise<void> }) {
  const [choices, setChoices] = useState<Source[]>([]);
  function choose(tracker: IssueTracker) {
    run(async () => {
      setChoices([]);
      const filters = await invoke<IssueFilters>("list_issue_filters", { tracker, repo: null }, LOCAL);
      const options = filters.teams.filter(t => !w.sources.some(s => s.tracker === tracker && s.id === t.id));
      if (!options.length) throw Error("No more sources available. Check your tracker connection.");
      setChoices(options.map(option => ({ ...option, tracker })));
    });
  }
  function change(source: Source, remove: boolean) {
    run(async () => {
      await request("issueSource", { workspace: w.id, ...source, remove });
      setChoices([]);
      await refresh();
    });
  }
  return <section className="settings-section" data-setting="Issue sources">
    <h2>Issue sources</h2>
    <div className="settings-card settings-rows">
      <p className="text-muted-foreground">Everyone can see the names of selected teams and repositories. Members read and edit issues with their own accounts.</p>
      {w.sources?.map(s => <div key={s.tracker + s.id} className="flex items-center justify-between gap-2">
        <span className="truncate">{label(s)}</span>
        {w.owner && <Button variant="outline" size="xs" onClick={() => change(s, true)}>Remove</Button>}
      </div>)}
      {w.owner && <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => choose("github")}>Add GitHub repository</Button>
        <Button size="sm" variant="outline" onClick={() => choose("linear")}>Add Linear team</Button>
        {!!choices.length && <SelectField label="Add issue source" placeholder="Choose source" size="sm" value={null}
          options={choices.map(s => ({ label: label(s), value: s.id }))} onChange={id => change(choices.find(s => s.id === id)!, false)} />}
      </div>}
    </div>
  </section>;
}

export function TrackerIssues({ source, search }: { source: Source; search: string }) {
  const [rows, setRows] = useState<Issue[]>();
  const [failed, setFailed] = useState(false);
  const [serial, refresh] = useState(0);
  const { id, tracker } = source;
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const results = await Promise.all([false, true].map(settled => {
          const query: IssueQuery = { tracker, teamId: id, projectId: null, text: null, label: null, issueType: null, scope: "all", settled };
          return invoke<Issue[]>("list_issues", { query, limit: 250 }, LOCAL);
        }));
        if (live) { setFailed(false); setRows(results.flat()); }
      } catch {
        if (live) { setFailed(true); setRows(undefined); }
      }
    };
    void load();
    const timer = setInterval(load, 60000);
    return () => { live = false; clearInterval(timer); };
  }, [tracker, id, serial]);
  return <section className="mt-3 border-t border-border pt-3">
    <div className="flex items-center justify-between"><h3 className="truncate font-medium">{label(source)}</h3>
      <Button size="icon-xs" variant="ghost" aria-label="Refresh issues" onClick={() => refresh(n => n + 1)}><RefreshCw /></Button>
    </div>
    {failed ? <p>Check your account and access to this source.</p> : !rows ? <p>Loading issues…</p> :
      <div className="max-h-72 overflow-auto">
        {!rows.length && <p>No issues found.</p>}
        {rows.filter(i => (i.identifier + " " + i.title).toLowerCase().includes(search.toLowerCase())).map(({ tracker, id, identifier, title, url, state }) =>
          <Button key={id} size="sm" variant="ghost" className="flex w-full justify-start font-normal" onClick={() =>
            editIssueTabs(tabs => openIssueTab(tabs, { tracker, id, identifier, title, url }))}>
            <span className="text-xs text-muted-foreground">{identifier}</span>
            <span className="truncate">{title}</span>
            <span className="ml-auto text-xs text-muted-foreground">{state.name}</span>
          </Button>)}
      </div>}
  </section>;
}
