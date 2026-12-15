import { useEffect, useState } from "react";
import { KeyRound, Puzzle, SquareTerminal, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { request, type Overview, type Project, type Workspace } from "@/lib/workspaceCloud";
import { ProjectSetup } from "./ProjectSetup";

export const panels = {
  setup: { label: "Setup and snapshots", icon: SquareTerminal },
  variable: { label: "Environment variables", icon: KeyRound },
  mcp: { label: "MCP servers", icon: Puzzle },
};
export type Panel = keyof typeof panels;
type Config = {
  setup: string; startup: string; snapshots: boolean; built?: { at: number; size: string };
  variables: string[]; shared: string[]; servers: { name: string; url: string }[];
};

export function ProjectEnvironment({ panel, close, workspace, project, owner, simulated, w, overview }: {
  panel: Panel; close: () => void; workspace: string; project: Project; owner: boolean; simulated: boolean;
  w?: Workspace; overview?: Overview;
}) {
  const [config, setConfig] = useState<Config>();
  const [shared, setShared] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [changed, setChanged] = useState(false);
  const mcp = panel === "mcp";
  const setup = panel === "setup";
  const supportsSetup = overview && "projectSetup" in overview && overview.projectSetup === true;
  const versioned = setup && w && supportsSetup;
  useEffect(() => {
    let closed = false;
    request<Config>("projectConfig", { workspace, project: project.id }).then(value => {
      if (!closed) setConfig(value);
    }).catch(e => { if (!closed) setError(e.message); });
    return () => { closed = true; };
  }, [workspace, project.id]);

  async function save(values: object, form?: HTMLFormElement) {
    setPending(true);
    setError("");
    try {
      const updated = await request<Config>("projectConfig", { workspace, project: project.id, edit: panel, shared, ...values });
      setConfig(updated);
      if (setup) {
        setChanged(false);
        if (!versioned) close();
      } else form?.reset();
    } catch (e) { setError((e as Error).message); }
    finally { setPending(false); }
  }
  const editable = !shared || owner;
  const content = <>
      {simulated && <p className="text-muted-foreground">Test mode saves these settings. Setup, snapshots and variables run on Boat only.</p>}
      {!config && !error && <p role="status">Loading settings…</p>}
      {config && <form className="grid gap-3" onChange={() => { if (versioned) setChanged(true); }} onSubmit={event => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        void save({ ...Object.fromEntries(data), snapshots: data.has("snapshots") }, form);
      }}>
        {setup ? <>
          {versioned && <p className="text-muted-foreground">Only your machines run these scripts, after the project scripts. Keep secrets in environment variables.</p>}
          <label className="grid gap-1">Setup script
            <textarea name="setup" aria-label="Setup script" disabled={pending} defaultValue={config.setup} className="resize-y rounded-xl border bg-background p-3 font-mono" rows={4} placeholder="pnpm install" />
          </label>
          <label className="flex items-center gap-2"><input type="checkbox" name="snapshots" disabled={pending} defaultChecked={config.snapshots} />
            {versioned ? "Allow private snapshots even when project snapshots are off" : "Snapshots enabled"}</label>
          {!versioned && <p className="text-muted-foreground">{config.built ? "Last built " + new Date(config.built.at * 1000).toLocaleString() + ". " : ""}
            Snapshots are private and only apply to matching machines. Keep secrets out of scripts.</p>}
          <label className="grid gap-1">Startup script
            <textarea name="startup" aria-label="Startup script" disabled={pending} defaultValue={config.startup} className="resize-y rounded-xl border bg-background p-3 font-mono" rows={3} placeholder="pnpm run build" />
            <span className="text-muted-foreground">Runs on every start with your environment variables.</span>
          </label>
        </> : <>
          {!mcp && <div className="flex gap-1">
            {[false, true].map(value => <Button key={String(value)} type="button" size="sm" disabled={pending}
              variant={shared === value ? "secondary" : "ghost"} onClick={() => setShared(value)} aria-pressed={shared === value}>
              {value ? "Shared" : "Personal"}
            </Button>)}
          </div>}
          <p className="text-muted-foreground">{mcp ? "Add an HTTPS MCP endpoint for your Cloud tasks." :
            shared ? "Available to all project members. Only the project creator can change shared variables." :
            (supportsSetup ? "Task values override personal values, which override shared values." : "Personal values override shared names.") +
            " Anyone who can direct your task may use them. Values are encrypted and masked after saving."}</p>
          {(mcp ? config.servers : (shared ? config.shared : config.variables).map(name => ({ name, url: "••••••••" }))).map(({ name, url }) =>
            <div className="flex items-center gap-2 border-b border-border pb-2" key={name}>
              <span className="truncate">{name}</span><span className="ml-auto truncate text-muted-foreground">{url}</span>
              {editable && <Button type="button" size="icon-sm" variant="ghost" aria-label={"Remove " + name} disabled={pending}
                onClick={() => void save({ name, remove: true })}><Trash2 /></Button>}
            </div>)}
          {editable && <div key={String(shared)} className="flex gap-2">
            <Input required name="name" aria-label="Name" placeholder={mcp ? "Name" : "KEY"} maxLength={80} />
            <Input required name={mcp ? "url" : "value"} aria-label={mcp ? "URL" : "Value"} autoComplete="off"
              type={mcp ? "url" : "password"} placeholder={mcp ? "https://…" : "Value"} />
          </div>}
        </>}
        <div className="flex justify-end gap-2">
          {!versioned && <Button type="button" variant="ghost" onClick={close}>Close</Button>}
          {editable && <Button disabled={pending || (!!versioned && !changed)}>{pending ? "Saving…" : versioned ? "Save personal settings" : "Save"}</Button>}
        </div>
      </form>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
  </>;
  if (versioned) return <ProjectSetup key={project.id} w={w} overview={overview} project={project} owner={owner} close={close}
    personal={content} personalSnapshots={config?.snapshots} personalPending={pending} personalChanged={changed} />;
  return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent className="max-h-[85vh] max-w-lg overflow-auto rounded-3xl text-ui [&_button]:rounded-full">
      <div>
        <DialogTitle>{panels[panel].label}</DialogTitle>
        <DialogDescription>{project.name || project.repo} · New Cloud tasks</DialogDescription>
      </div>
      {content}
    </DialogContent>
  </Dialog>;
}
