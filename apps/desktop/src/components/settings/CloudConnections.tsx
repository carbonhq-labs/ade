import { useEffect, useRef, useState } from "react";
import { ChevronDown, Ellipsis, Plus, Search } from "lucide-react";
import AgentIcon from "@/components/AgentIcon";
import GitHubIcon from "@/components/GitHubIcon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { useSubscriptionUsage } from "@/hooks/useSubscriptionUsage";
import { cloudProviders, providerIds, type CloudLoginSettings, type CloudProvider } from "@/lib/cloudAccounts";
import { serverName } from "@/lib/servers";
import { subscriptionRemaining } from "@/lib/subscriptionUsage";
import { invoke, LOCAL } from "@/lib/transport";
import type { Account, AgentAccounts, SubscriptionUsage } from "@/types/events";
import { drawer } from "./ConnectionCard";
import CloudClaudeSetup from "./CloudClaudeSetup";
import CloudLoginGuide from "./CloudLoginGuide";

function Mark({ id, tile }: { id: CloudProvider; tile?: boolean }) {
  return <span aria-hidden className={`grid shrink-0 place-items-center rounded-md ${tile ? "size-9 border border-border bg-background [&_svg]:size-5" : "size-8 bg-foreground/8"}`}>
    {id === "github" ? <GitHubIcon className="size-4" /> : <AgentIcon harness={id} brand={tile} className="size-4" />}
  </span>;
}

function Picker({ pick, connected }: { pick: (id: CloudProvider) => void; connected: CloudProvider[] }) {
  const [query, setQuery] = useState("");
  const matches = providerIds.filter((id) => {
    const p = cloudProviders[id];
    return [id, p.name, p.host, p.title, p.command].join(" ").toLowerCase().includes(query.trim().toLowerCase());
  });
  return (
    <DialogContent className={`${drawer} content-start`}>
      <DialogTitle className="text-sm">Add a connection</DialogTitle>
      <DialogDescription className="sr-only">Choose a provider to set up sign-in for Cloud.</DialogDescription>
      <div className="relative">
        <Search className="absolute top-2 left-2.5 size-4 text-muted-foreground" />
        <Input aria-label="Search providers" placeholder="Search providers" className="rounded-md pl-8 text-ui md:text-ui" type="search"
          value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {["Subscriptions", "Source control"].map((group) => {
        const ids = matches.filter(id => (id === "github") === (group === "Source control"));
        return ids.length > 0 && <div key={group} className="grid gap-2 [&+div]:mt-2">
          <h3 className="font-medium">{group}</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {ids.map((id) => <button type="button" key={id} onClick={() => pick(id)}
              className="flex min-w-0 cursor-pointer items-center gap-3 rounded-lg border border-border bg-foreground/4 p-3 text-left hover:bg-foreground/8">
              <Mark id={id} tile />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{cloudProviders[id].name}</span>
                <span className="block truncate text-muted-foreground">{cloudProviders[id].host}</span>
              </span>
              {connected.includes(id) && <span className="text-xs text-muted-foreground">Manage</span>}
            </button>)}
          </div>
        </div>;
      })}
      {!matches.length && <p role="status" className="py-4 text-center text-muted-foreground">No matching providers</p>}
    </DialogContent>
  );
}

function Allowance({ percent }: { percent: number | null }) {
  if (percent === null) return <span className="text-muted-foreground">—</span>;
  return <span className="flex items-center gap-1.5 tabular-nums">
    <span aria-hidden className="flex gap-px">{Array.from({ length: 7 }, (_, i) => (
      <span key={i} className={`h-2.5 w-[3px] rounded-sm ${i < Math.round(percent * 7 / 100) ? "bg-foreground/65" : "bg-foreground/15"}`} />
    ))}</span>
    {Math.round(percent)}%
  </span>;
}

function Usage({ row, now }: { row?: SubscriptionUsage; now: number }) {
  const get = (label: string) => {
    const window = row?.windows.find((w) => w.label === label);
    if (!window || !row) return null;
    const percent = subscriptionRemaining({ ...row, windows: [window] }, now);
    return percent === null ? null : { percent, reset: window.resetsAt };
  };
  const short = get("5 hours");
  const week = get("Weekly");
  const reset = week?.reset ?? short?.reset;
  return <>
    <div className="hidden @lg:block"><Allowance percent={short?.percent ?? null} /></div>
    <div className="hidden @lg:block"><Allowance percent={week?.percent ?? null} /></div>
    <span className="hidden text-muted-foreground @lg:block">
      {reset ? new Date(reset).toLocaleDateString(undefined, { weekday: "short" }) : "—"}
    </span>
  </>;
}

const grid = "grid grid-cols-[minmax(0,1fr)_6rem] items-center gap-2 px-4 @lg:grid-cols-[minmax(0,1fr)_5rem_5rem_4rem_6rem]";

export default function CloudConnections({ server, agents, github, onVerified }: {
  server: string;
  agents: AgentAccounts[] | null;
  github: Account | false | null;
  onVerified: (server: string) => void;
}) {
  const local = server === LOCAL;
  const [view, setView] = useState<CloudProvider | "picker" | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  function openDrawer(button: HTMLButtonElement, next: CloudProvider | "picker") {
    opener.current = button;
    setView(next);
  }
  useEffect(() => {
    if (!view) {
      opener.current?.focus();
      opener.current = null;
    }
  }, [view]);

  const [expanded, setExpanded] = useState<CloudProvider | null>(null);
  const [settings, setSettings] = useState<CloudLoginSettings>();
  const [claude, setClaude] = useState<string | null>(null);
  const [labels, setLabels] = useLocalStorage<Record<string, string>>("carbon.cloudLabels", {});
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [revision, setRevision] = useState(0);
  const { rows, now } = useSubscriptionUsage(server);

  useEffect(() => {
    if (!local) return;
    let active = true;
    void Promise.all([
      invoke<CloudLoginSettings>("cloud_login_settings", {}, LOCAL),
      invoke<string | null>("cloud_claude_label", {}, LOCAL),
    ]).then(([prefs, name]) => {
      if (!active) return;
      setSettings(prefs);
      setClaude(name);
      setError("");
    }).catch(() => { if (active) setError("Couldn’t read Cloud connections. Check your Mac Keychain."); });
    return () => { active = false; };
  }, [local, agents, revision]);

  async function toggle(id: CloudProvider, enabled: boolean) {
    setSaving(true);
    setError("");
    try {
      await invoke("set_cloud_login_enabled", { id, enabled }, LOCAL);
      setSettings((prev) => prev && ({ ...prev,
        disabled: enabled ? prev.disabled.filter((key) => key !== id) : [...prev.disabled, id],
      }));
    } catch {
      setError("Couldn’t change sharing. Try again.");
    } finally {
      setSaving(false);
    }
  }

  const connections = providerIds.flatMap((id) => {
    const account = id === "github" ? github || null
      : agents?.find((a) => a.harness === id)?.accounts.find((a) => a.state === "logged_in");
    const saved = local && id === "claude_code" && claude;
    const canShare = local && (id === "github" || (id === "codex" && settings?.codex)
      || (id === "claude_code" && (!!saved || settings?.claude)));
    if (!saved && account?.state !== "logged_in" && !(canShare && id !== "github")) return [];
    const usage = !saved && account ? rows.find((r) => r.harness === id) : undefined;
    const identity = id === "github" ? account?.detail : account?.detail?.match(/[^\s<>]+@[^\s<>]+/)?.[0];
    const name = saved || labels[`${server}/${id}`] || identity || (account?.provider && account.label)
      || account?.authType || account?.label || cloudProviders[id].name;
    return [{ id, name, usage, canShare }];
  });

  const cancel = () => setView(null);
  const actions = {
    back: () => setView("picker"),
    cancel,
    done: (target = server) => { cancel(); setRevision((n) => n + 1); onVerified(target); },
  };

  return (
    <section className="@container grid gap-2 text-ui">
      <div>
        <h3 className="font-medium">Your connections</h3>
        <p className="mt-1 text-muted-foreground">{local
          ? "Choose which logins to share with agents and setup scripts on private Cloud machines."
          : `Accounts signed in on ${serverName(server)}.`}</p>
      </div>
      <div className="overflow-hidden rounded-lg border border-border bg-foreground/3">
        <div className="flex items-center justify-between px-4 py-4">
          <span className="font-medium">{agents === null ? "Loading connections…" :
            `${connections.length} connection${connections.length === 1 ? "" : "s"}`}</span>
          <Button variant="ghost" size="icon-sm" aria-label="Add a connection" onClick={(e) => openDrawer(e.currentTarget, "picker")}><Plus /></Button>
        </div>
        {connections.length > 0 && <div className={`${grid} hidden border-t border-border py-3 text-xs text-muted-foreground @lg:grid`}>
          <span className="pl-11">Account</span><span>5h left</span><span>7d left</span><span>Refreshes</span>
        </div>}
        {connections.map(({ id, name, usage, canShare }) => {
          const provider = cloudProviders[id];
          const enabled = !!settings && !settings.disabled.includes(id);
          const open = expanded === id;
          return <div key={id} className="border-t border-border">
            <div className={`${grid} py-3.5`}>
              <div className="flex min-w-0 items-center gap-3">
                <Mark id={id} />
                <div className="min-w-0">
                  <p className="truncate font-medium">{name}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {provider.name}{usage?.plan ? `, ${usage.plan} plan` : ""}{local && !canShare ? " · This Mac only" : ""}
                  </p>
                </div>
              </div>
              <Usage row={usage} now={now} />
              <div className="flex items-center justify-end gap-1">
                {canShare && <Switch className="mr-1 data-[state=checked]:bg-[#4365ec] [&_span]:bg-white"
                  checked={enabled} disabled={!settings || saving} aria-label={`Share ${provider.name} with Cloud`}
                  onCheckedChange={(next) => void toggle(id, next)} />}
                <Button variant="ghost" size="icon-sm" aria-label={`Manage ${provider.name}`} onClick={(e) => openDrawer(e.currentTarget, id)}><Ellipsis /></Button>
                <Button variant="ghost" size="icon-sm" aria-label={`${provider.name} details`} aria-expanded={open}
                  onClick={() => setExpanded(open ? null : id)}><ChevronDown className={open ? "rotate-180" : ""} /></Button>
              </div>
            </div>
            {open && <p className="px-4 pb-3 text-xs text-muted-foreground">
              {!local ? `This login stays on ${serverName(server)}.`
                : !canShare ? "For Cloud tasks, sign in on a connected Cloud machine."
                : enabled ? "Shared when a private Cloud machine starts or resumes and its environment allows it."
                : "Sharing is off. Existing machines may still have a copy."}
            </p>}
          </div>;
        })}
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <Dialog open={view !== null} onOpenChange={(next) => { if (!next) cancel(); }}>
        {view === "picker" ? <Picker connected={connections.map((c) => c.id)} pick={setView} />
          : view === "claude_code" && local ? <CloudClaudeSetup label={claude} {...actions} />
          : view && <CloudLoginGuide {...actions} id={view} initial={server} labels={labels}
            saveLabel={(key, name) => setLabels((prev) => ({ ...prev, [key]: name }))} />}
      </Dialog>
    </section>
  );
}
