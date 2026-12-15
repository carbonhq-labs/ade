import { useEffect, useRef, useState, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { loadOverview, request } from "@/lib/workspaceCloud";

export type NamedCommand = { repo: string; name: string; timeout: number };
type Setup = { version: number; logs: string[]; commands: NamedCommand[]; variables: string[]; repositories: string[] };
type Edit = { name: string; remove?: true };

export function MachineSetup({ workspace, id, atom, running, children }: {
  workspace: string; id: string; atom: boolean; running: boolean; children: (commands: NamedCommand[]) => ReactNode;
}) {
  const [setup, setSetup] = useState<Setup>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<Edit>();
  const [ttl, setTtl] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const password = useRef<HTMLInputElement>(null);
  const subject = atom ? "Atom" : "task";

  useEffect(() => {
    let live = true;
    setSetup(undefined);
    setConfirm(undefined);
    setError("");
    request<Setup>("machineSetup", { workspace, id }).then(data => {
      if (live) setSetup(data);
    }).catch(e => { if (live) setError(String(e)); });
    return () => { live = false; };
  }, [workspace, id, refresh, running]);

  async function apply(edit: Edit) {
    setBusy(true);
    setError("");
    const values = edit.remove ? edit : { ...edit, value: password.current!.value, ...(ttl && { ttl }) };
    form.current!.reset();
    setConfirm(undefined);
    try {
      setSetup(await request<Setup>("taskVariable", { workspace, id, ...values }));
      setTtl(0);
      await loadOverview();
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }

  return <fieldset disabled={busy} className="grid min-w-0 gap-4">
    <section className="grid min-w-0 gap-2 border-t border-border pt-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium">Project setup{setup && (setup.version ? ` · v${setup.version}` : " · Default")}</h3>
        <Button size="xs" variant="ghost" disabled={!!confirm} onClick={() => setRefresh(n => n + 1)}>Refresh setup</Button>
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!setup && !error && <p role="status">Loading setup…</p>}
      {setup && <>
        <p className="text-xs text-muted-foreground">{setup.repositories.filter(Boolean).join(", ") || "No cloned repositories"}</p>
        <details>
          <summary className="cursor-pointer">Setup log</summary>
          <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-muted/50 p-3 text-xs whitespace-pre-wrap">{setup.logs.join("\n") || "No setup logs yet."}</pre>
        </details>
      </>}
    </section>
    {setup && <section className="grid min-w-0 gap-2 border-t border-border pt-3">
      <h3 className="font-medium">{atom ? "Atom" : "Task"} variables</h3>
      <p className="text-xs text-muted-foreground">These override personal and shared values. Anyone directing this {subject} can use them.</p>
      {setup.variables.map(name => <div key={name} className="flex items-center gap-2">
        <code className="mr-auto">{name}</code>
        <span className="text-muted-foreground">••••••••</span>
        <Button type="button" aria-label={"Remove " + name} size="icon-sm" variant="ghost" disabled={!!confirm}
          onClick={() => setConfirm({ name, remove: true })}><Trash2 /></Button>
      </div>)}
      <form ref={form} onSubmit={e => {
        e.preventDefault();
        if (!busy && !confirm) setConfirm({ name: String(new FormData(e.currentTarget).get("name")) });
      }}>
        <fieldset disabled={!!confirm} className="grid min-w-0 gap-2">
          <div className="flex gap-2">
            <Input name="name" aria-label="Variable name" placeholder="KEY" required pattern="[A-Za-z_][A-Za-z0-9_]*" maxLength={80} autoComplete="off" spellCheck={false} />
            <Input ref={password} aria-label="Variable value" placeholder="Value" required type="password" maxLength={8192} autoComplete="new-password" />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SelectField size="sm" label="Variable lifetime" value={ttl} onChange={setTtl}
              options={[{ value: 0, label: "No expiry" }, { value: 900, label: "15 minutes" }, { value: 3600, label: "1 hour" }, { value: 86400, label: "24 hours" }]} />
            <Button size="sm" variant="outline">Set variable</Button>
          </div>
        </fieldset>
      </form>
      {ttl > 0 && !confirm?.remove && <p className="text-xs text-muted-foreground">The machine also stops when this variable expires.</p>}
      {confirm && <div className="grid gap-2 rounded-lg bg-muted/50 p-3">
        <p>{confirm.remove ? "Remove" : setup.variables.includes(confirm.name) ? "Replace" : "Set"} <code>{confirm.name}</code>? {running && "This stops the machine and interrupts active work. "}Resume to apply the change.</p>
        <div className="flex justify-end gap-2">
          <Button size="sm" variant="ghost" onClick={() => setConfirm(undefined)}>Cancel</Button>
          <Button size="sm" variant={running || confirm.remove ? "destructive" : "default"} onClick={() => void apply(confirm)}>
            {running ? (confirm.remove ? "Stop and remove" : "Stop and save") : (confirm.remove ? "Remove variable" : "Save variable")}
          </Button>
        </div>
      </div>}
    </section>}
    {children(setup?.commands ?? [])}
  </fieldset>;
}
