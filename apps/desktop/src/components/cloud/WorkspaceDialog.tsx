import { useEffect, useState } from "react";
import { Cloud, LoaderCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import {
  openCloudTask, openCloudSettings, cloudDialog, managedCloud, useCloudSync, useCloudAccount, request, type Launch,
} from "@/lib/workspaceCloud";

import { CopyDialog } from "./SharedItems";
import Workspace from "./Workspace";
import { useCloud } from "./useCloud";
export type { Run } from "./useCloud";

export default function WorkspaceDialog() {
  useCloudSync();
  const { w, ready } = useCloudAccount();
  if (!managedCloud || !w?.plan) return null;
  return <><CopyDialog /><WorkspaceActions key={String(ready)} /></>;
}

function WorkspaceActions() {
  const [launch, setLaunch] = useState<(Launch & { serial: number })>();
  const { ready, w } = useCloudAccount();
  useEffect(() => cloudDialog.subscribe(action => {
    if (ready || action.machine) setLaunch(previous => ({ ...action, serial: (previous?.serial ?? 0) + 1 }));
  }), [ready]);
  useEffect(() => openCloudTask.subscribe(() => setLaunch(undefined)), []);
  useEffect(() => openCloudSettings.subscribe(() => setLaunch(undefined)), []);
  if (!launch || (!ready && !w?.machines.some(machine => machine.id === launch.machine))) return null;
  return <Dialog open onOpenChange={open => { if (!open) setLaunch(undefined); }}>
    <DialogContent aria-describedby={undefined} className="flex max-h-[92dvh] w-[94vw] max-w-[835px] motion-reduce:animate-none [&_button]:rounded-full [&_button]:transition-colors [&_button:active]:scale-none! [&_button:active]:translate-none! flex-col gap-0 overflow-y-auto p-0 text-ui">
      <Content key={launch.serial} launch={launch} />
    </DialogContent>
  </Dialog>;
}

function Content({ launch }: { launch: Launch }) {
  const { overview, w, plan, busy, error, setSelected, run, refresh } = useCloud();
  if (!overview || !w || !plan) return null;
  return <>
    <header className="flex items-center gap-2 border-b border-border px-5 py-4 pr-12">
      <Cloud className="size-4" />
      <DialogTitle>Carbon Cloud</DialogTitle>
      <span className="text-xs text-muted-foreground">{overview.demo ? "Local test" : "Polar sandbox"}</span>
      <span className="ml-auto" />
      {busy ? <LoaderCircle aria-label="Working" className="size-4 animate-spin" /> :
        <Button size="icon-xs" variant="ghost" aria-label="Refresh workspace" onClick={() => run(async () => {
          if (w.owner) await request("sync", { workspace: w.id });
          await refresh();
        })}><RefreshCw /></Button>}
    </header>
    {error && <p role="alert" className="mx-5 mt-3 text-destructive">{error}</p>}
    <fieldset disabled={busy} className="min-w-0 p-5">
      <SelectField size="sm" label="Workspace" value={w.id} options={overview.workspaces.filter(x => x.plan).map(x => ({ value: x.id, label: x.name }))}
        onChange={setSelected} className="mb-4 max-w-56" />
      <Workspace key={w.id} w={w} overview={overview} launch={launch} plan={plan}
        refresh={refresh} run={run} connect={() => openCloudSettings.emit("accounts")} />
    </fieldset>
  </>;
}
