import { useCallback, useEffect, useRef, useState } from "react";
import { Tabs } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { loadOverview, request, type Overview, type Project, type Workspace } from "@/lib/workspaceCloud";
import { ProjectSetupBuilds, type BuildTarget } from "./ProjectSetupBuilds";
import { ProjectSetupRepos } from "./ProjectSetupRepos";
import type { Setup } from "./ProjectSetupTypes";

type Draft = Pick<Setup, "version" | "repositories" | "snapshots">;
const tabs = ["Repositories", "Snapshots", "History", "Personal"];

function validate({ repositories }: Draft) {
  const seen = new Set<string>();
  for (const [i, repo] of repositories.entries()) {
    if (i && !repo.repo.trim()) return `Repository ${i + 1} needs a GitHub owner and name.`;
    if (seen.has(repo.repo.toLowerCase())) return `${repo.repo} is already in this project.`;
    seen.add(repo.repo.toLowerCase());
    if (repo.fromFile) continue;
    const name = repo.repo || "Project folder";
    const entries = [...repo.startup, ...repo.commands];
    if (entries.some(e => !e.name.trim() || !e.command.trim())) return `${name}: give each entry a name and command.`;
    if (Object.values(repo.timeouts).some(t => !Number.isInteger(t) || t < 60 || t > 3600))
      return `${name}: use 60–3600 seconds for initialize and refresh.`;
    if (repo.startup.some(e => !Number.isInteger(e.timeout) || e.timeout < 1 || e.timeout > 3600))
      return `${name}: use 1–3600 seconds for startup.`;
    if (repo.commands.some(e => !Number.isInteger(e.timeout) || e.timeout < 60 || e.timeout > 21600))
      return `${name}: use 60–21600 seconds for commands.`;
    if (repo.startup.some(e => e.port != null && (!Number.isInteger(e.port) || e.port < 1 || e.port > 65535)))
      return `${name}: choose a port between 1 and 65535.`;
  }
}

export function ProjectSetup({ overview, w, project, owner, close, personal, personalSnapshots, personalPending, personalChanged }: {
  overview: Overview; w: Workspace; project: Project; owner: boolean; close: () => void;
  personal: React.ReactNode; personalSnapshots?: boolean; personalPending: boolean; personalChanged: boolean;
}) {
  const [setup, setSetup] = useState<Setup>();
  const [draft, setDraft] = useState<Draft>();
  const [tab, setTab] = useState(tabs[0]);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [readError, setReadError] = useState("");
  const [discard, setDiscard] = useState(false);
  const [rollback, setRollback] = useState<{ version: number; expected: number }>();
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const n = ++generation.current;
    try {
      const current = await request<Setup>("projectSetup", { workspace: w.id, project: project.id });
      if (generation.current !== n) return;
      setSetup(current);
      setReadError("");
    } catch (e) {
      if (generation.current === n) setReadError((e as Error).message);
    }
  }, [w.id, project.id]);
  useEffect(() => {
    if (!personalPending) void refresh();
    return () => { ++generation.current; };
  }, [refresh, personalPending]);
  useEffect(() => {
    if (pending || readError || !setup?.builds.some(b => b.state === "building")) return;
    const timer = window.setTimeout(refresh, 4000);
    return () => window.clearTimeout(timer);
  }, [setup, pending, readError, refresh]);

  const current = setup && draft ? { ...setup, ...draft } : setup;
  const busy = !!pending || personalPending;
  const dirty = !!draft || personalChanged;
  const stale = draft && draft.version !== setup?.version;
  const problem = draft && validate(draft);
  function change(patch: Partial<Draft>) {
    if (!current || !owner) return;
    const { version, repositories, snapshots } = current;
    setError("");
    setDiscard(false);
    setDraft({ version, repositories, snapshots, ...patch });
  }
  async function submit(action: "save" | "rollback" | "sync" | "build", target?: BuildTarget) {
    if (!current || busy || stale || (!target && !owner)) return;
    const { version, snapshots, repositories } = current;
    const ids = { workspace: w.id, project: project.id };
    ++generation.current;
    setPending(action);
    setError("");
    try {
      if (target) {
        const key = "carbon.projectBuild." + JSON.stringify([import.meta.env.VITE_CARBON_CLOUD_URL, overview.user.id,
          w.id, project.id, version, target.mode, target.size, target.harness]);
        const requestId = localStorage.getItem(key) || crypto.randomUUID();
        localStorage.setItem(key, requestId);
        await request("projectBuild", { ...ids, version, ...target, requestId });
        localStorage.removeItem(key);
        await refresh();
      } else {
        const data = action === "save" ? { repositories, snapshots } : action === "rollback" ? { version: rollback?.version } : {};
        const updated = await request<Setup>("projectSetup", { ...ids, edit: action, expected: version, ...data });
        setSetup(updated);
        setDraft(undefined);
        setReadError("");
        setRollback(undefined);
        void loadOverview().catch(() => {});
      }
    } catch (e) { setError((e as Error).message); }
    finally { setPending(""); }
  }
  function dismiss() {
    if (busy) return;
    if (dirty) setDiscard(true);
    else close();
  }
  return <Dialog open onOpenChange={open => { if (!open) dismiss(); }}>
    <DialogContent dismissible={!busy} className="flex h-[min(86vh,46rem)] w-[calc(100%-1.5rem)] max-w-2xl flex-col gap-0 overflow-hidden p-0 text-ui">
      <header className="px-5 pt-4 pr-12">
        <DialogTitle>Setup and snapshots</DialogTitle>
        <DialogDescription className="truncate">{project.name || project.repo} · {setup?.version ? `Version ${setup.version}` : "New Cloud machines"}</DialogDescription>
      </header>
      <Tabs.Root value={tab} onValueChange={value => { setTab(value); setRollback(undefined); setDiscard(false); }}
        className="flex min-h-0 flex-1 flex-col">
        <Tabs.List aria-label="Setup settings" className="flex flex-wrap gap-1 border-b px-4 py-3">
          {tabs.map(name => <Tabs.Trigger asChild key={name} value={name}>
            <Button size="sm" className="max-[420px]:px-1.5 max-[420px]:text-xs" variant={tab === name ? "secondary" : "ghost"}>{name}</Button>
          </Tabs.Trigger>)}
        </Tabs.List>
        {tabs.map(name => <Tabs.Content forceMount value={name} key={name}
          className="min-h-0 flex-1 overflow-y-auto px-5 py-4 focus-visible:outline-ring data-[state=inactive]:hidden">
          {name === "Personal" ? <fieldset disabled={busy} className="grid gap-3">{personal}</fieldset> :
            !current ? !readError && <p role="status">Loading project setup…</p> :
            <fieldset disabled={busy} className="grid min-w-0 gap-4">
              {name === "Repositories" && <>
                <p className="text-xs text-muted-foreground">{owner ? "Project members can read these scripts." : "Only the project creator can edit this setup."} Keep secrets in environment variables.</p>
                {(overview.local || overview.demo || overview.preview) && <p className="text-xs text-muted-foreground">This workspace saves setup but doesn’t run scripts.</p>}
                <ProjectSetupRepos repositories={current.repositories} owner={owner} change={repositories => change({ repositories })} />
              </>}
              {name === "Snapshots" && <ProjectSetupBuilds overview={overview} w={w} project={project} owner={owner}
                setup={current} change={snapshots => change({ snapshots })} personalSnapshots={personalSnapshots}
                dirty={dirty} readError={readError} build={target => void submit("build", target)} refresh={refresh} />}
              {name === "History" && <>
                <p className="text-muted-foreground">Each saved version applies to new machines. Rolling back creates a new version without changing existing machines.</p>
                {!current.history.length && <p>No versions saved yet.</p>}
                {draft && <p>Save or discard your project changes before rolling back.</p>}
                {current.history.map(row => <div key={row.version} className="flex flex-wrap items-center gap-2 border-t pt-3">
                  <div className="mr-auto min-w-0">
                    <h3 className="font-medium">Version {row.version}{current.version === row.version && " · Current"}</h3>
                    <p className="text-xs wrap-anywhere text-muted-foreground">{new Date(row.at * 1000).toLocaleString()} · {row.source}</p>
                  </div>
                  {owner && row.version !== current.version && !draft && (rollback?.version === row.version && rollback.expected === current.version ? <>
                    <Button size="sm" variant="ghost" onClick={() => setRollback(undefined)}>Cancel</Button>
                    <Button size="sm" onClick={() => void submit("rollback")}>Restore version {row.version}</Button>
                  </> : <Button size="sm" variant="outline" onClick={() => setRollback({ version: row.version, expected: current.version })}>Roll back</Button>)}
                </div>)}
              </>}
            </fieldset>}
        </Tabs.Content>)}
      </Tabs.Root>
      <footer className="grid gap-2 border-t px-5 py-3">
        {tab !== "Personal" && <>
          {(error || readError || stale || problem) && <div className="flex items-center justify-between gap-2">
            <p role="alert" className="text-destructive wrap-anywhere">{stale ? "A newer version is available. Discard your edits to load it." : error || readError || problem}</p>
            {(readError || (error && !draft)) && <Button size="sm" variant="outline" disabled={busy}
              onClick={() => { setError(""); void refresh(); }}>Reload</Button>}
          </div>}
          {pending && <p role="status">{pending === "build" ? "Starting build…" : "Updating setup…"}</p>}
        </>}
        {discard ? <div className="flex flex-wrap items-center justify-end gap-2">
          <span className="mr-auto">Discard unsaved changes?</span>
          <Button variant="ghost" size="sm" onClick={() => setDiscard(false)}>Keep editing</Button>
          <Button variant="destructive" size="sm" onClick={close}>Discard and close</Button>
        </div> : <div className="flex flex-wrap items-center justify-end gap-2">
          {owner && current && tab !== "Personal" && <>
            {!draft && current.repositories.some(r => r.fromFile) && <Button size="sm" className="mr-auto" variant="outline"
              disabled={busy} onClick={() => void submit("sync")}>Sync setup files</Button>}
            {draft && <Button size="sm" className="mr-auto" variant="ghost" disabled={busy}
              onClick={() => { setDraft(undefined); setError(""); void refresh(); }}>Discard edits</Button>}
          </>}
          <Button variant="ghost" size="sm" disabled={busy} onClick={dismiss}>Close</Button>
          {owner && current && tab !== "Personal" && <Button size="sm" disabled={busy || !draft || !!problem || !!stale}
            onClick={() => void submit("save")}>Save version</Button>}
        </div>}
      </footer>
    </DialogContent>
  </Dialog>;
}
