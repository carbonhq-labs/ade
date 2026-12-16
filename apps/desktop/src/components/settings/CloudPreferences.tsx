import SignIn from "@/components/cloud/SignIn";
import WorkspaceSetup from "@/components/cloud/WorkspaceSetup";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { loadOverview, managedCloud, request, signOut, useCloudAccount, type Workspace } from "@/lib/workspaceCloud";

type Account = { providers: string[]; sessions: { id: string; current: boolean; created: string; expires: string; device?: string }[] };
type Event = { id: string; action: string; actor: string; created: number };
type Usage = { creator: string; size: string; kind: string; started: number; weight: number; seconds: number };
const options = (values: string[]) => values.map(value => ({ value, label: value }));
const date = (seconds: number) => new Date(seconds * 1000).toLocaleString();

export function AccountSettings() {
  const { overview } = useCloudAccount();
  const [showPlans, setShowPlans] = useState(false);
  const [account, setAccount] = useState<Account>();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const user = overview?.user;
  const onboarding = !!(overview?.hosted || overview?.sandbox);
  useEffect(() => {
    let current = true;
    if (user && !onboarding) request<Account>("accountDetails", {}).then(data => {
      if (current) setAccount(data);
    }).catch(e => { if (current) setStatus(e.message); });
    return () => { current = false; };
  }, [user?.id, onboarding]);
  if (!user) return managedCloud ? <div data-setting="Sign in"><SignIn /></div> : null;
  async function update(path: string, form?: HTMLFormElement, revoke?: string) {
    setBusy(true);
    setStatus("");
    try {
      if (path === "logout") return await signOut();
      if (path !== "revoke") await request("api/auth/" + path, form ? Object.fromEntries(new FormData(form)) : {});
      if (path === "change-password") form?.reset();
      if (path === "update-user") await loadOverview();
      setAccount(await request<Account>("accountDetails", { revoke }));
      setStatus(path === "revoke" ? "Session revoked." : path === "update-user" ? "Profile saved." : path === "change-password" ? "Password changed." : "Signed out of other sessions.");
    } catch (e) { setStatus(String(e)); }
    finally { setBusy(false); }
  }
  return <fieldset disabled={busy} className="settings-section min-w-0 text-ui">
    <h2>Profile</h2>
    <div className="settings-card settings-rows">
      {onboarding ? <div data-setting="Display name" className="flex items-center justify-between gap-2"><span>Display name</span>
        <span className="truncate text-muted-foreground">{user.name}</span></div>
        : <form className="flex items-center gap-2" data-setting="Display name" onSubmit={e => { e.preventDefault(); void update("update-user", e.currentTarget); }}>
        <label className="mr-auto" htmlFor="account-name">Display name</label>
        <Input className="max-w-60" id="account-name" name="name" required maxLength={80} defaultValue={user.name} />
        <Button size="sm">Save</Button>
      </form>}
      <div className="flex flex-wrap items-center gap-2"><span className="mr-auto">{user.email}</span>
        {account?.providers.map(p => <span className="capitalize text-muted-foreground" key={p}>{p === "credential" ? "Email" : p}</span>)}
        <Button variant="outline" size="sm" onClick={() => update("logout")}>Log out</Button></div>
    </div>
    <div data-setting="Plans and workspaces" className="mt-5">
      {onboarding ? <WorkspaceSetup key={user.id} /> : <><Button variant="outline" size="sm" aria-expanded={showPlans} onClick={() => setShowPlans(!showPlans)}>
        Plans and workspaces
      </Button>
      {showPlans && <div className="mt-4"><WorkspaceSetup /></div>}</>}
    </div>
    {status && <p role="status" className="px-4">{status}</p>}
    {account?.providers.includes("credential") && <>
      <h2 className="mt-5">Password</h2>
      <form className="settings-card grid gap-2 p-4" data-setting="Password" onSubmit={e => { e.preventDefault(); void update("change-password", e.currentTarget); }}>
        <Input aria-label="Current password" name="currentPassword" type="password" autoComplete="current-password" required placeholder="Current password" />
        <Input aria-label="New password" name="newPassword" type="password" autoComplete="new-password" minLength={8} required placeholder="New password" />
        <Button size="sm" className="justify-self-end">Change password</Button>
      </form>
    </>}
    {account && <><h2 className="mt-5">Sessions</h2>
      <div data-setting="Sessions" className="settings-card settings-rows">
        {account.sessions.map(s => <div key={s.id} className="flex items-center gap-2">
          <div className="mr-auto min-w-0"><p className="truncate">{s.current ? "This device" : s.device || "Another device"}</p>
            <p className="text-xs text-muted-foreground">Signed in {new Date(s.created).toLocaleString()} · Expires {new Date(s.expires).toLocaleDateString()}</p></div>
          {!s.current && <Button variant="outline" size="sm" onClick={() => update("revoke", undefined, s.id)}>Revoke</Button>}
        </div>)}
        {account.sessions.length > 1 && <div><Button variant="outline" size="sm" onClick={() => update("revoke-other-sessions")}>Log out of other devices</Button></div>}
      </div></>}
  </fieldset>;
}

export function Workflow({ w, change }: { w: Workspace; change: (action: string, data: object) => void }) {
  const flow = w.workflow ?? { prefix: "ISS", states: ["Open", "In progress", "Done"], labels: [] };
  return <form className="settings-section" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const list = (name: string) => String(data.get(name)).split("\n").map(v => v.trim()).filter(Boolean);
    change("workflow", { prefix: data.get("prefix"), states: list("states"), labels: list("labels") });
  }}>
    <h2>Workspace issues</h2>
    <fieldset disabled={!w.owner} className="settings-card settings-rows">
      <label data-setting="Issue prefix" className="flex items-center justify-between">Issue prefix
        <Input name="prefix" required pattern="[a-zA-Z]{1,8}" maxLength={8} className="w-24 uppercase" defaultValue={flow.prefix} /></label>
      {(["states", "labels"] as const).map(key => <label key={key} data-setting={key === "states" ? "Issue states" : "Labels"} className="grid gap-2">
        {key === "states" ? "Issue states" : "Labels"}
        <span className="text-muted-foreground">{key === "states" ? "Enter one state per line. New issues start in the first state." : "Enter one label per line."}</span>
        <textarea name={key} rows={4} className="rounded-xl border border-border bg-background px-3 py-2" defaultValue={flow[key].join("\n")} />
      </label>)}
      <div className="flex items-center gap-2"><span className="mr-auto text-muted-foreground">GitHub and Linear keep their own workflows.</span>
        {w.owner && <Button size="sm">Save</Button>}</div>
    </fieldset>
  </form>;
}

export function Report({ w, activity }: { w: Workspace; activity?: boolean }) {
  const [error, setError] = useState("");
  const [events, setEvents] = useState<Event[]>([]);
  const [usage, setUsage] = useState<Usage[]>([]);
  const [filter, setFilter] = useState("");
  const [member, setMember] = useState("");
  const [group, setGroup] = useState("Day");
  const [days, setDays] = useState("Period");
  useEffect(() => {
    let live = true;
    setError("");
    const loading = activity ? request<Event[]>("activity", { workspace: w.id }).then(rows => { if (live) setEvents(rows); })
      : request<Usage[]>("usage", { workspace: w.id }).then(rows => { if (live) setUsage(rows); });
    loading.catch(e => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [w, activity]);
  const name = (id: string) => w.members.find(m => m.id === id)?.name ?? "Former member";
  if (error) return <p role="alert">{error}</p>;
  if (activity) {
    const rows = events.filter(e => (!member || e.actor === member) && (e.action + " " + name(e.actor)).toLowerCase().includes(filter.toLowerCase()));
    return <section className="settings-section" data-setting="Audit log">
      <h2>Audit log</h2>
      <div className="settings-card settings-rows">
        <div className="flex gap-2"><Input type="search" aria-label="Filter activity" placeholder="Search recent activity" value={filter} onChange={e => setFilter(e.target.value)} />
          <SelectField label="Member" value={member} onChange={setMember} options={[{ value: "", label: "All members" }, ...w.members.map(m => ({ value: m.id, label: m.name }))]} /></div>
        {!rows.length && <p className="text-muted-foreground">No matching activity.</p>}
        {rows.map(e => <div className="flex flex-wrap items-center justify-between gap-2" key={e.id}>
          <div>{e.action}<p className="text-muted-foreground">{name(e.actor)}</p></div><time className="text-muted-foreground">{date(e.created)}</time>
        </div>)}
      </div>
    </section>;
  }
  const totals = new Map<string, number>();
  const since = days === "Period" ? 0 : Date.now() / 1000 - parseInt(days) * 86400;
  for (const row of usage) {
    let start = Math.max(row.started, since);
    const end = row.started + row.seconds;
    while (start < end) {
      const dt = new Date(start * 1000);
      const key = group === "Member" ? name(row.creator) : group === "Machine" ? row.size : group === "Type" ? row.kind : dt.toLocaleDateString();
      const until = group === "Day" ? Math.min(end, dt.setHours(24, 0, 0, 0) / 1000) : end;
      totals.set(key, (totals.get(key) ?? 0) + (until - start) * row.weight / 60);
      start = until;
    }
  }
  const max = Math.max(...totals.values());
  return <section className="settings-section" data-setting="Usage breakdown">
    <h2>{w.admin ? "Workspace breakdown" : "My usage"}</h2>
    <div className="settings-card settings-rows tabular-nums">
      <div className="flex flex-wrap gap-2"><SelectField label="Group by" value={group} onChange={setGroup} options={options(["Day", "Member", "Machine", "Type"])} />
        <SelectField label="Date range" value={days} onChange={setDays} options={options(["Period", "7 days", "1 day"])} /></div>
      {!totals.size && <p className="text-muted-foreground">No machine usage in this period.</p>}
      {[...totals].map(([key, value]) => <div key={key} className="grid grid-cols-[7rem_1fr_auto] items-center gap-3">
        <span className="truncate">{key}</span><div className="rounded-full bg-muted"><div className="h-2 rounded-full bg-foreground/70" style={{ width: value / max * 100 + "%" }} /></div>
        <span>{value.toLocaleString(undefined, { maximumFractionDigits: 2 })} min</span>
      </div>)}
    </div>
  </section>;
}
