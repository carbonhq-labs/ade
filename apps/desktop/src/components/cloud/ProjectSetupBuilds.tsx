import { useState } from "react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { cloudProviders, type CloudProvider } from "@/lib/cloudAccounts";
import { sizeAllowed } from "@/lib/taskOptions";
import type { Overview, Project, Workspace } from "@/lib/workspaceCloud";
import type { Build, Setup } from "./ProjectSetupTypes";

export type BuildTarget = { mode: "test" | "activate"; size: string; harness: string };
const agent = (id: string) => cloudProviders[id as CloudProvider]?.name ?? id;
const status: Record<Build["state"], string> = {
  building: "Building", verified: "Verified", active: "Active", stale: "Stale", failed: "Failed",
};

export function ProjectSetupBuilds({ overview, w, project, owner, setup, change, personalSnapshots, dirty, readError, build, refresh }: {
  overview: Overview; w: Workspace; project: Project; owner: boolean; setup: Setup;
  change: (snapshots: boolean) => void; personalSnapshots?: boolean; dirty: boolean; readError: string;
  build: (target: BuildTarget) => void; refresh: () => void;
}) {
  const sizes = overview.sizes.filter(s => sizeAllowed(w, s));
  const agents = Object.keys(overview.agents);
  const [machine, setMachine] = useState(project.size);
  const [selected, setSelected] = useState<string>();
  const size = sizes.find(s => s.id === machine)?.id ?? sizes[0]?.id;
  const harness = selected && agents.includes(selected) ? selected : agents[0];
  const building = setup.builds.some(b => b.state === "building");
  const enabled = setup.snapshots || personalSnapshots;
  const reason = project.fileCount ? "Snapshots aren’t available for uploaded folders." :
    !("setupBuilds" in overview) || overview.compute === false || overview.local || overview.demo || overview.preview ?
      "Building snapshots requires a private worker with compute enabled." :
    !overview.setupBuilds ? "This Boat account can’t save snapshots. New machines run setup from scratch." :
    !size || !harness ? "Choose a workspace with an available machine and agent." :
    readError ? "Refresh the build status before starting another build." :
    dirty ? "Save or discard your changes before building." :
    building ? "A build is in progress. Its status updates automatically." : "";
  return <div className="grid gap-4">
    <label className="flex items-center justify-between gap-4">
      <span className="font-medium">Allow project snapshots
        <span className="block text-xs font-normal text-muted-foreground">Each member builds their own private snapshots. Machines without a match run setup from scratch.</span>
      </span>
      <Switch aria-label="Allow project snapshots" disabled={!owner} checked={setup.snapshots} onCheckedChange={change} />
    </label>
    <section className="grid gap-3 border-t pt-4">
      <div>
        <h3 className="font-medium">Build a private snapshot</h3>
        <p className="mt-1 text-xs text-muted-foreground">Both actions use workspace minutes to build and restore a fresh snapshot.
          A test leaves your active snapshot alone. Activation replaces it only after the restore passes.</p>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="grid min-w-0 gap-1">Machine size
          <SelectField label="Machine size" value={size} onChange={setMachine} options={sizes.map(s =>
            ({ value: s.id, label: `${s.cpu} CPU / ${s.ram} GB · ${s.weight}× minutes` }))} />
        </div>
        <div className="grid min-w-0 gap-1">Agent
          <SelectField label="Agent" value={harness} onChange={setSelected} options={agents.map(value => ({ value, label: agent(value) }))} />
        </div>
      </div>
      {reason ? <p role="status" className="text-xs text-muted-foreground">{reason}</p> :
        !enabled && <p className="text-xs text-muted-foreground">To activate a snapshot, allow it here or in Personal.</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" variant="outline" disabled={!!reason} onClick={() => build({ size, harness, mode: "test" })}>Test build</Button>
        <Button size="sm" disabled={!!reason || !enabled} onClick={() => build({ size, harness, mode: "activate" })}>Build and activate</Button>
      </div>
    </section>
    <section className="grid gap-2 border-t pt-3">
      <div className="flex items-center justify-between">
        <h3 className="font-medium">Your builds</h3>
        <Button variant="ghost" size="xs" onClick={refresh}>Refresh status</Button>
      </div>
      {!setup.builds.length && <p className="text-xs text-muted-foreground">No builds yet.</p>}
      {setup.builds.map(b => {
        const retry = b.state === "failed" && b.version === setup.version && (b.mode === "test" || b.mode === "activate");
        const available = sizes.some(s => s.id === b.size) && agents.includes(b.harness);
        return <div className="flex items-start gap-2 border-t py-2" key={b.id}>
          <details className="min-w-0 flex-1">
            <summary className="cursor-pointer wrap-anywhere">
              <span className={b.state === "failed" ? "text-destructive" : "font-medium"}>{status[b.state]}</span>
              <span className="text-muted-foreground"> · {b.mode === "test" ? "Test" : "Activation"} · v{b.version} · {b.size} · {agent(b.harness)}</span>
              <span className="mt-0.5 block text-xs text-muted-foreground">{new Date(b.at * 1000).toLocaleString()} · Build log</span>
            </summary>
            <pre className="mt-2 max-h-52 overflow-auto rounded-lg bg-muted/50 p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap select-text">
              {b.logs.join("\n") || "No log output yet."}
            </pre>
          </details>
          {retry && available && <Button size="xs" variant="outline" disabled={!!reason || (b.mode === "activate" && !enabled)}
            onClick={() => build({ mode: b.mode === "test" ? "test" : "activate", size: b.size, harness: b.harness })}>Retry {b.mode === "test" ? "test" : "activation"}</Button>}
        </div>;
      })}
    </section>
  </div>;
}
