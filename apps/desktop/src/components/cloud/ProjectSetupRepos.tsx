import { useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, inputClassName } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { Repo } from "./ProjectSetupTypes";

export function ProjectSetupRepos({ repositories, owner, change }: {
  repositories: Repo[]; owner: boolean; change: (repositories: Repo[]) => void;
}) {
  const [selected, select] = useState(0);
  const index = Math.min(selected, repositories.length - 1);
  const repo = repositories[index];
  const primary = index === 0;
  const update = (patch: Partial<Repo>) => change(repositories.map((r, i) => i === index ? { ...r, ...patch } : r));
  function add() {
    select(repositories.length);
    change([...repositories, {
      repo: "", branch: "", lazy: false, scripts: { initialize: "", refresh: "" },
      timeouts: { initialize: 1800, refresh: 600 }, startup: [], commands: [],
    }]);
  }
  return <div className="grid gap-4">
    <div className="flex flex-wrap items-end gap-2">
      <div className="grid min-w-0 flex-[1_1_12rem] gap-1">
        <h3 className="font-medium">Repositories ({repositories.length})</h3>
        <SelectField label="Repository" value={index} onChange={select} className="w-full shrink"
          options={repositories.map((r, i) => ({ value: i, label: (r.repo || (i ? "New repository" : "Project folder")) +
            (i ? r.lazy ? " · On demand" : " · Always" : " · Primary") }))} />
      </div>
      {owner && <Button variant="outline" onClick={add}><Plus />Add repository</Button>}
    </div>
    <div className="flex flex-wrap items-end gap-3">
      {!primary && <label className="grid min-w-0 flex-[1_1_12rem] gap-1">GitHub repository
        <Input readOnly={!owner} value={repo.repo} placeholder="owner/repository"
          onChange={e => update({ repo: e.target.value, sha: undefined })} />
      </label>}
      {(!primary || repo.repo) && <label className="grid min-w-0 flex-[1_1_8rem] gap-1">Base branch
        <Input readOnly={!owner} value={repo.branch} placeholder="Repository default" maxLength={200}
          onChange={e => update({ branch: e.target.value, sha: undefined })} />
      </label>}
      {!primary && <div className="flex items-end gap-2">
        <div className="grid gap-1">
          Clone
          <SelectField label="Clone" value={repo.lazy ? "lazy" : "always"} disabled={!owner}
            options={[{ value: "always", label: "Always" }, { value: "lazy", label: "On demand" }]}
            onChange={value => update({ lazy: value === "lazy" })} />
        </div>
        {owner && <IconButton label="Remove repository" onClick={() => {
          change(repositories.filter((_, i) => i !== index));
          select(index - 1);
        }}><Trash2 /></IconButton>}
      </div>}
    </div>
    {(!primary || repo.repo) && <label className="flex items-center justify-between gap-3">
      <span>Use <code>.carbon/setup.json</code>
        <span className="block text-xs text-muted-foreground">Read scripts, startup and commands from the base branch, not the task branch.
          {repo.fromFile && (repo.sha ? ` Synced at ${repo.sha.slice(0, 8)}.` : " Save to load the file.")}</span>
      </span>
      <Switch aria-label="Use .carbon/setup.json" disabled={!owner} checked={!!repo.fromFile}
        onCheckedChange={fromFile => update({ fromFile, sha: undefined })} />
    </label>}
    {(!repo.fromFile || repo.sha) && <>
      {(["initialize", "refresh"] as const).map(phase =>
        <section key={phase} className="grid gap-2 border-t pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-medium">{phase === "initialize" ? "Initialize" : "Refresh"}</h3>
              <p className="text-xs text-muted-foreground">{phase === "initialize" ? "Runs on a fresh checkout." : "Runs when the checkout moves to a new commit."}</p>
            </div>
            <Timeout name={phase} readOnly={!owner || !!repo.fromFile} value={repo.timeouts[phase]}
              change={value => update({ timeouts: { ...repo.timeouts, [phase]: value } })} />
          </div>
          <textarea aria-label={phase === "initialize" ? "Initialize script" : "Refresh script"}
            className={cn(inputClassName, "h-auto resize-y py-2 font-mono text-xs md:text-xs")}
            rows={3} spellCheck={false} readOnly={!owner || !!repo.fromFile} value={repo.scripts[phase]}
            placeholder="pnpm install --frozen-lockfile"
            onChange={e => update({ scripts: { ...repo.scripts, [phase]: e.target.value } })} />
        </section>)}
      {(["startup", "commands"] as const).map(kind => <Entries key={kind} kind={kind}
        rows={repo[kind]} editable={owner && !repo.fromFile} change={rows => update({ [kind]: rows })} />)}
    </>}
  </div>;
}

function Timeout({ name, value, change, readOnly }: {
  name: string; value: number; change: (value: number) => void; readOnly: boolean;
}) {
  return <label className="flex items-center gap-1.5 text-xs text-muted-foreground">Timeout
    <Input aria-label={`${name} timeout in seconds`} type="number" min={1} value={value || ""} readOnly={readOnly}
      onChange={e => change(Number(e.target.value))} className="h-7 w-20 text-foreground tabular-nums" />s
  </label>;
}

function IconButton({ label, children, onClick, disabled }: {
  label: string; children: React.ReactNode; onClick: () => void; disabled?: boolean;
}) {
  return <Tooltip><TooltipTrigger asChild>
    <Button size="icon-sm" variant="ghost" disabled={disabled} onClick={onClick} aria-label={label}>{children}</Button>
  </TooltipTrigger><TooltipContent>{label}</TooltipContent></Tooltip>;
}

function Entries({ kind, rows, editable, change }: {
  kind: "startup" | "commands"; rows: Repo["startup"]; editable: boolean; change: (rows: Repo["startup"]) => void;
}) {
  const startup = kind === "startup";
  const label = startup ? "startup entry" : "command";
  function move(from: number, to: number) {
    const next = [...rows];
    next.splice(to, 0, ...next.splice(from, 1));
    change(next);
  }
  return <section className="grid gap-2 border-t pt-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">{startup ? "Startup" : "Named commands"}</h3>
      {editable && <Button variant="outline" size="sm" onClick={() => change([...rows, { name: "", command: "", timeout: startup ? 300 : 1800 }])}>
        <Plus />Add {label}
      </Button>}
    </div>
    <p className="text-xs text-muted-foreground">{startup ? "Runs in order on each start. Set a port to wait for a service to listen." :
      "Run these on demand from the machine’s Jobs panel."}</p>
    {rows.map((row, i) => {
      const name = `${label} ${i + 1}`;
      const set = (patch: Partial<typeof row>) => change(rows.map((r, j) => j === i ? { ...r, ...patch } : r));
      return <div key={i} className="grid gap-2 rounded-xl bg-muted/40 p-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {startup && <span className="text-muted-foreground tabular-nums">{i + 1}.</span>}
          <Input className="min-w-0 flex-[1_1_8rem]" aria-label={`${name} name`} value={row.name} readOnly={!editable}
            placeholder={startup ? "Service name" : "Command name"} onChange={e => set({ name: e.target.value })} />
          {editable && <div className="ml-auto flex">
            {startup && <>
              <IconButton label={`Move ${name} up`} disabled={!i} onClick={() => move(i, i - 1)}><ArrowUp /></IconButton>
              <IconButton label={`Move ${name} down`} disabled={i === rows.length - 1} onClick={() => move(i, i + 1)}><ArrowDown /></IconButton>
            </>}
            <IconButton label={`Remove ${name}`} onClick={() => change(rows.filter((_, j) => j !== i))}><Trash2 /></IconButton>
          </div>}
        </div>
        <textarea className={cn(inputClassName, "h-auto resize-y font-mono text-xs md:text-xs")} spellCheck={false} rows={2}
          aria-label={`${name} script`} placeholder={startup ? "pnpm dev" : "pnpm test"} value={row.command}
          readOnly={!editable} onChange={e => set({ command: e.target.value })} />
        <div className="flex flex-wrap items-center gap-3">
          {startup && <label className="flex items-center gap-1.5 text-xs text-muted-foreground">Ready on port
            <Input className="h-7 w-24 text-foreground tabular-nums" aria-label={`${name} port`} type="number" min={1} max={65535}
              placeholder="Optional" value={row.port ?? ""} readOnly={!editable} onChange={e => set({ port: e.target.value ? Number(e.target.value) : undefined })} />
          </label>}
          <Timeout name={name} value={row.timeout} readOnly={!editable} change={timeout => set({ timeout })} />
        </div>
      </div>;
    })}
  </section>;
}
