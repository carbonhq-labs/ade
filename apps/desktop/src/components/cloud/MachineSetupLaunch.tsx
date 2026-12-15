import { createRef, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { request, type Workspace } from "@/lib/workspaceCloud";

type Checkout = { repo: string; branch: string; lazy: boolean };
export type LaunchSetup = () => { repositories?: string[]; variables?: Record<string, string> } | null;

export function MachineSetupLaunch({ ref, w, project, weight, atom, simulated }: {
  ref: Ref<LaunchSetup>; w: Workspace; project: string; weight?: number; atom?: boolean; simulated: boolean;
}) {
  const [repos, setRepos] = useState<Checkout[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [variables, setVariables] = useState<{ id: number; name: string; input: React.RefObject<HTMLInputElement | null> }[]>([]);
  const next = useRef(0);
  const details = useRef<HTMLDetailsElement>(null);
  const [error, setError] = useState("");
  const subject = atom ? "Atom" : "task";
  const count = selected.length + variables.length;
  useEffect(() => {
    let live = true;
    setFailed(false);
    request<{ repositories: Checkout[] }>("projectSetup", { workspace: w.id, project }).then(result => {
      if (live) setRepos(result.repositories);
    }).catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [w.id, project, attempt]);

  useImperativeHandle(ref, () => () => {
    const names = variables.map(v => v.name.trim());
    if (variables.some((v, i) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(names[i]) || !v.input.current?.value) ||
        new Set(names).size !== names.length) {
      details.current!.open = true;
      setError("Give each variable a unique name and a value, or remove the row.");
      return null;
    }
    setError("");
    const values = Object.fromEntries(variables.map((v, i) => [names[i], v.input.current!.value]));
    for (const v of variables) v.input.current!.value = "";
    return {
      ...(selected.length && { repositories: selected }),
      ...(variables.length && { variables: values }),
    };
  });

  const always = repos?.filter(r => !r.lazy && r.repo);
  return <div className="grid min-w-0 gap-1.5 text-ui wrap-anywhere">
    <details ref={details}>
      <summary className="cursor-pointer font-medium">
        Repositories and {subject} variables
        {count > 0 && <span className="font-normal text-muted-foreground"> · {count} added</span>}
      </summary>
      <div className="mt-2 grid max-h-[36dvh] min-w-0 gap-2 overflow-y-auto rounded-xl bg-muted/50 p-3">
        {failed ? <div role="alert" className="flex items-center justify-between gap-2">
          Couldn’t load repositories.<Button type="button" size="xs" variant="outline" onClick={() => setAttempt(n => n + 1)}>Retry</Button>
        </div> : !repos ? <p role="status">Loading repositories…</p> : <>
          {!!always?.length && <p className="text-muted-foreground">Always cloned: {always.map(r => r.repo).join(", ")}</p>}
          {repos.filter(r => r.lazy).map(({ repo, branch }) => <label key={repo} className="flex items-center gap-2">
            <input type="checkbox" checked={selected.includes(repo)} onChange={e => setSelected(e.target.checked ? [...selected, repo] : selected.filter(r => r !== repo))} />
            <span>Clone {repo}{branch && <span className="text-muted-foreground"> · {branch}</span>}</span>
          </label>)}
        </>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium">{atom ? "Atom" : "Task"} variables</span>
          <Button type="button" size="xs" variant="outline" disabled={variables.length >= 50} onClick={() => {
            setVariables([...variables, { id: next.current++, name: "", input: createRef<HTMLInputElement>() }]);
          }}><Plus />Add variable</Button>
        </div>
        <p className="text-xs text-muted-foreground">These override personal and shared values. Anyone directing this {subject} can use them. Values aren’t saved in drafts.</p>
        {variables.map((v, i) => <div key={v.id} className="flex items-center gap-2">
          <Input aria-label={`Variable ${i + 1} name`} autoComplete="off" maxLength={80} placeholder="KEY" spellCheck={false} value={v.name}
            onChange={e => setVariables(variables.map(row => row === v ? { ...v, name: e.target.value } : row))} />
          <Input aria-label={`Variable ${i + 1} value`} type="password" placeholder="Value" autoComplete="new-password" maxLength={8192} ref={v.input} />
          <Button type="button" size="icon-sm" variant="ghost" aria-label={`Remove variable ${i + 1}`}
            onClick={() => { setVariables(variables.filter(row => row !== v)); setError(""); }}><Trash2 /></Button>
        </div>)}
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </div>
    </details>
    <p className="text-xs text-muted-foreground">{simulated ? "Test mode. No provider charges." : weight
      ? `${w.name} covers machine time at ${weight}×. Model usage goes to your connection.`
      : "Choose an available machine size."}</p>
  </div>;
}
