import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import AgentIcon from "@/components/AgentIcon";
import GitHubIcon from "@/components/GitHubIcon";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { checkDevice, external, githubApp, githubDevice, type DeviceLogin, macConnection, nativeMac, request, type Overview, type Provider } from "@/lib/workspaceCloud";
import { useCloud, type Run } from "./useCloud";

export const providers = {
  anthropic: { label: "Anthropic", agents: "Claude Code and pi", icon: "claude_code" },
  openai: { label: "OpenAI", agents: "Codex and pi", icon: "codex" },
  xai: { label: "xAI", agents: "Grok Build", icon: "grok" },
  mistral: { label: "Mistral", agents: "Mistral Vibe", icon: "vibe" },
  vercel: { label: "Vercel AI Gateway", agents: "fx", icon: "fx" },
  github: { label: "GitHub", agents: "Repository access", icon: "github" },
} as const;

export function ProviderSettings() {
  const { overview, busy, run, refresh, error } = useCloud();
  if (!overview || !overview.workspaces.some(w => w.plan)) return null;
  return <fieldset disabled={busy} data-setting="Your connections" className="min-w-0 text-ui">
    <Connections overview={overview} run={run} refresh={refresh} />
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </fieldset>;
}

export default function Connections({ overview, run, refresh }: {
  overview: Overview; run: Run; refresh: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<Provider>();
  const [removing, setRemoving] = useState(false);
  const [device, setDevice] = useState<DeviceLogin>();
  const [failure, setFailure] = useState("");
  useEffect(() => {
    if (!device) return;
    let live = true;
    let interval = Math.max(5, device.interval) * 1000;
    const end = Date.now() + device.expires_in * 1000;
    let timer = setTimeout(poll, interval);
    async function poll() {
      const result = await checkDevice(device!.device_code).catch(() => null);
      if (!live) return;
      if (result?.access_token) {
        setDevice(undefined);
        change("github", result.access_token);
      } else if (Date.now() < end && (result?.error === "authorization_pending" || result?.error === "slow_down")) {
        if (result.error === "slow_down") interval += 5000;
        timer = setTimeout(poll, interval);
      } else {
        setDevice(undefined);
        setFailure("GitHub sign-in didn’t finish. Try again.");
      }
    }
    return () => { live = false; clearTimeout(timer); };
  }, [device]);
  function change(provider: Provider, key?: string) {
    run(async () => {
      const result = await request<{ version?: string }>(key ? "connect" : "disconnect", { provider, key });
      try {
        if (!overview.local) await macConnection(overview.user.id, { ...overview.versions, [provider]: result.version }, provider, key);
        setEditing(undefined);
        setRemoving(false);
      } finally { await refresh(); }
    });
  }
  if (overview.compute === false) return <p className="py-4 text-muted-foreground">This preview keeps provider connections on your Mac. Cloud machines are unavailable.</p>;
  return <section className="mx-auto max-w-xl py-2">
    <h2 className="text-lg font-medium">Your connections</h2>
    <p className="mt-1 mb-4 text-muted-foreground">{overview.local ? "Local test. Connect Anthropic to try the sample agent. No credentials needed." :
      nativeMac ? "Connect once for this Mac and all your Carbon Cloud machines. Other servers stay separate." :
        "Connect once for all your Carbon Cloud machines."}</p>
    <div className="divide-y divide-border rounded-xl border border-border">
      {(Object.keys(providers) as Provider[]).map(id => {
        const { label, agents, icon } = providers[id];
        const connected = overview.connections.includes(id);
        const open = editing === id;
        return <div key={id} className="grid gap-3 px-4 py-3">
          <div className="flex items-center gap-3">
            <div className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted [&_svg]:size-4">
              {icon === "github" ? <GitHubIcon className="size-4" /> : <AgentIcon harness={icon} brand className="size-4" />}
            </div>
            <div className="mr-auto"><div className="font-medium">{label}</div><span className="text-xs text-muted-foreground">{agents}</span></div>
            {connected && <span className="flex items-center gap-1 text-xs text-muted-foreground"><Check className="size-3.5" />{overview.mac && !overview.mac.includes(id) ? "Cloud only" : "Connected"}</span>}
            <Button size="xs" variant="outline" aria-expanded={open} aria-label={(connected ? "Manage " : "Connect ") + label}
              onClick={() => { setDevice(undefined); setFailure(""); setEditing(open ? undefined : id); setRemoving(false); }}>{open ? "Close" : connected ? "Manage" : "Connect"}</Button>
          </div>
          {open && (device ? <div className="grid gap-2">
            <p>Enter <strong className="select-all font-mono">{device.user_code}</strong> on GitHub to allow read access to selected repositories.</p>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" size="xs" onClick={() => setDevice(undefined)}>Cancel</Button>
              <Button size="xs" onClick={() => void external("https://github.com/login/device")}>Open GitHub</Button>
            </div>
          </div> : removing ? <div className="grid gap-2">
            <p>Disconnect {label}? {id === "github" ? "Existing checkouts will stay on their machines." : "This stops your Cloud machines using this connection. Restart local agents to apply the change."}</p>
            <div className="flex justify-end gap-2">
              <Button size="xs" variant="ghost" onClick={() => setRemoving(false)}>Cancel</Button>
              <Button size="xs" variant="destructive" onClick={() => change(id)}>Confirm disconnect</Button>
            </div>
          </div> : <form className="grid gap-2" onSubmit={e => {
            e.preventDefault();
            const form = e.currentTarget;
            const key = overview.local ? "demo" : String(new FormData(form).get("key")).trim();
            form.reset();
            if (key) change(id, key);
          }}>
            {id === "github" && githubApp && !overview.local && <>
              {failure && <p role="alert" className="text-destructive">{failure}</p>}
              <Button type="button" variant="outline" size="sm" onClick={() => run(async () => {
                setFailure("");
                setDevice(await githubDevice());
              })}>Sign in with GitHub</Button>
            </>}
            {!overview.local && id === "github" && <p className="text-xs text-muted-foreground">For automatic reviews, grant write access to pull requests on the selected repositories.</p>}
            {!overview.local && id !== "github" && <p className="text-xs text-muted-foreground">Use a provider API key. Device-bound subscriptions stay on this Mac.</p>}
            {!overview.local && <Input autoFocus required autoComplete="new-password" spellCheck={false} type="password" name="key"
              aria-label={label + " key"} placeholder={id === "github" ? "Fine-grained token with read access to selected repositories" : label + " API key"} />}
            <div className="flex items-center justify-end gap-2">
              {connected && <Button type="button" className="mr-auto" variant="ghost" size="xs" onClick={() => setRemoving(true)}>Disconnect</Button>}
              <Button size="xs">{overview.local ? "Use test connection" : connected ? "Replace key" : "Save connection"}</Button>
            </div>
          </form>)}
        </div>;
      })}
    </div>
    {!overview.local && <p className="mt-3 text-xs text-muted-foreground">
      Carbon encrypts your keys{nativeMac ? " and saves a copy in Mac Keychain" : ""}. Shared Atoms use their creator’s model budget. Anyone with access can read their checkout.
    </p>}
  </section>;
}
