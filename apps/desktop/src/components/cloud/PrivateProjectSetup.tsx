import { useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { canProvision, hasPrivateWorkflows, loadOverview, request, type Overview } from "@/lib/workspaceCloud";

export function PrivateProjectSetup({ overview, workspace }: { overview: Overview; workspace: string }) {
  const [rows, setRows] = useState<number[]>([]);
  const next = useRef(0);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const { versions } = overview;

  async function submit(form: HTMLFormElement) {
    if (busy || saved || !canProvision(overview, workspace)) return;
    const data = new FormData(form);
    const field = (key: string) => String(data.get(key) ?? "").trim();
    const repo = field("repo");
    if (!/^[a-z0-9][a-z0-9-]*\/[a-z0-9_][a-z0-9._-]*$/i.test(repo)) {
      return setError("Use a GitHub repository in the form owner/repo.");
    }
    const variables: Record<string, string> = Object.create(null);
    for (const id of rows) {
      const name = field(`name-${id}`);
      if (!/^[a-z_]\w*$/i.test(name) || name === "__proto__" || name in variables) {
        return setError("Use a unique variable name starting with a letter or underscore.");
      }
      variables[name] = String(data.get(`value-${id}`) ?? "");
    }
    setBusy(true);
    setError("");
    try {
      const { ticket } = await request<{ ticket: string }>("onboarding/setup", { workspace });
      if (!form.isConnected || !canProvision(overview, workspace) || typeof ticket !== "string" || !ticket.trim()) {
        return setError("Setup changed. Check your account and workspace before trying again.");
      }
      await request<{ id: string }>("provision", {
        repo, branch: field("branch"), initialize: field("initialize"), variables,
        ...(!versions.anthropic && { anthropic: field("anthropic") }),
        ...(!versions.github && { github: field("github") }),
      }, ticket);
      form.reset();
      setSaved(true);
      await loadOverview().catch(() => {});
    } catch (error) {
      const status = error instanceof Error && "status" in error ? error.status : null;
      setError(error instanceof Error && (status === 400 || status === 409 || status === 429)
        ? error.message : "Couldn’t confirm setup. Refresh your workspace before retrying.");
    } finally { setBusy(false); }
  }

  if (saved) return <div className="grid gap-3">
    <p role="status">Project saved. Waiting for your workspace to update.</p>
    <Button variant="outline" onClick={() => void loadOverview().catch(() => setError("Couldn’t refresh your workspace."))}>Refresh</Button>
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </div>;

  return <form autoComplete="off" onSubmit={event => { event.preventDefault(); void submit(event.currentTarget); }}>
    <fieldset className="grid min-w-0 gap-3" disabled={busy}>
      <div className="grid grid-cols-[3fr_2fr] gap-2">
        <label className="grid min-w-0 gap-1">GitHub repository
          <Input autoFocus required name="repo" placeholder="owner/repo" maxLength={180} spellCheck={false} />
        </label>
        <label className="grid min-w-0 gap-1">Branch
          <Input name="branch" placeholder="Default" maxLength={200} spellCheck={false} />
        </label>
      </div>
      {versions.anthropic ? <p>Using your saved Anthropic API key.</p> :
        <label className="grid gap-1">Anthropic API key
          <Input type="password" required name="anthropic" autoComplete="off" />
        </label>}
      {versions.github ? <p>Using your saved GitHub token.</p> :
        <label className="grid gap-1">GitHub read-only token
          <Input type="password" required name="github" autoComplete="off" />
          <span className="text-xs text-muted-foreground">Grant read-only access to this repository’s contents.{hasPrivateWorkflows(overview) && " For private reviews, also grant read-only access to pull requests."}</span>
        </label>}
      <label className="grid gap-1">Initialize command (optional)
        <Input name="initialize" placeholder="pnpm install" spellCheck={false} />
      </label>
      {rows.map((id, index) => <div key={id} className="flex items-center gap-2">
        <Input name={`name-${id}`} aria-label={`Variable name ${index + 1}`} required placeholder="NAME" maxLength={80} spellCheck={false} />
        <Input name={`value-${id}`} aria-label={`Variable value ${index + 1}`} required placeholder="Value" type="password" autoComplete="off" maxLength={8192} />
        <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove variable ${index + 1}`}
          onClick={() => setRows(rows.filter(row => row !== id))}><X /></Button>
      </div>)}
      <Button className="justify-self-start" type="button" variant="outline" size="sm" disabled={rows.length >= 50}
        onClick={() => setRows([...rows, next.current++])}><Plus />Add environment variable</Button>
      <p className="text-xs text-pretty text-muted-foreground">
        Only use trusted code. The agent can read these variables after initialization. The initialize command cannot. Anthropic bills your key separately.
      </p>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <Button>{busy ? "Setting up…" : "Create private project"}</Button>
    </fieldset>
  </form>;
}
