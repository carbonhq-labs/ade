import { useWorkspacePreview } from "@/components/WorkspacePreview";
import WorkspaceSetup from "@/components/cloud/WorkspaceSetup";
import { Reviews } from "./Reviews";
import { CloudApiKeys } from "./CloudApiKeys";
import { Workflow, Report } from "./CloudPreferences";
import { TrackerSources } from "@/components/cloud/TrackerSources";
import { useState } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";
import Workspace, { visibilityOptions } from "@/components/cloud/Workspace";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { openCloudSettings, external, loadOverview, request, selectWorkspace, useCloudAccount, type Overview, type ProjectSetup, type Workspace as Team } from "@/lib/workspaceCloud";

type Section = "General" | "Members" | "Projects" | "Machines" | "Billing" | "Usage" | "Issues" | "Activity" | "Reviews";

export default function WorkspaceSettings({ section, projectSetup }: { section: Section; projectSetup?: ProjectSetup }) {
  const { w, overview, plan } = useCloudAccount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const preview = useWorkspacePreview();
  if (preview && (preview.demo || !w) && section === "General") return <preview.Settings />;
  if (!w || !overview) return null;
  const refresh = async () => { await loadOverview(); };
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn’t update workspace."); }
    finally { setBusy(false); }
  };
  const change = (action: string, data: object) => run(async () => {
    await request(action, { workspace: w.id, ...data });
    await refresh();
  });
  return <fieldset disabled={busy} className="grid min-w-0 gap-6 text-ui [&_button]:rounded-full! [&_button]:transition-colors! [&_button:active]:scale-none! [&_button:active]:translate-none!">
    <div className="flex flex-wrap items-center gap-2 px-4">
      <SelectField label="Workspace" size="sm" className="max-w-60" value={w.id}
        options={overview.workspaces.map(item => ({ value: item.id, label: item.name }))}
        onChange={id => { setError(""); selectWorkspace(id); }} />
      <span className="mr-auto text-muted-foreground">{plan?.name ?? "Inactive"} · {w.owner ? "Owner" : w.admin ? "Admin" : "Member"}</span>
      <Button variant="ghost" size="icon-xs" aria-label="Refresh workspace" onClick={() => run(async () => {
        if (w.owner) await request("sync", { workspace: w.id });
        await refresh();
      })}><RefreshCw className={busy ? "animate-spin" : ""} /></Button>
    </div>
    {error && <p role="alert" className="px-4 text-destructive">{error}</p>}
    {section === "General" && preview && <preview.Settings />}
    {section === "General" ? <General key={w.id} w={w} overview={overview} change={change} /> :
      !plan ? <div data-setting="Plan" className="settings-card grid justify-items-start gap-3 p-4">
        <p>{w.owner ? "This workspace has no active subscription." : "Ask the owner to renew workspace access."}</p>
        {w.owner && (w.billing ? <Button onClick={() => run(async () => {
          await external((await request<{ url: string }>("portal", { workspace: w.id })).url);
        })}>Manage subscription</Button> : <Button onClick={() => openCloudSettings.emit("cloudAccount")}>Choose a plan</Button>)}
      </div> : section === "Reviews" ? <Reviews key={w.id} w={w} overview={overview} /> :
      section === "Issues" ? <Workflow key={w.id} w={w} change={change} /> :
      section === "Activity" ? w.admin && <Report key={w.id} w={w} activity /> :
      section === "Usage" ? <><Usage w={w} minutes={plan.minutes} /><Report key={w.id} w={w} /></> :
      <div className="settings-card px-4">
        <Workspace key={w.id + section} w={w} overview={overview} plan={plan} section={section} launch={projectSetup ?? {}}
          refresh={refresh} run={run} connect={() => openCloudSettings.emit("accounts")} />
      </div>}
    {plan && section === "Projects" && <TrackerSources key={w.id} w={w} run={run} refresh={refresh} />}
  </fieldset>;
}

function General({ w, overview, change }: { w: Team; overview: Overview; change: (action: string, data: object) => void }) {
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  const action = w.owner ? "Delete workspace" : "Leave workspace";
  return <>
    <div className="settings-card settings-rows">
      <form data-setting="Workspace name" className="flex flex-wrap items-center gap-2" onSubmit={event => {
        event.preventDefault();
        change("rename", { name: new FormData(event.currentTarget).get("name") });
      }}>
        <label htmlFor="workspace-name" className="mr-auto">Workspace name</label>
        <Input key={w.name} id="workspace-name" className="max-w-60" required maxLength={80}
          name="name" defaultValue={w.name} readOnly={!w.owner || !w.plan} />
        {w.owner && w.plan && <Button size="sm">Save</Button>}
      </form>
      <div data-setting="Workspace ID" className="flex flex-wrap items-center gap-2">
        <span className="mr-auto">Workspace ID</span>
        <span className="select-all font-mono text-xs text-muted-foreground">{w.id}</span>
        <Button size="icon-xs" variant="ghost" aria-label={copied ? "Copied" : "Copy workspace ID"} onClick={async () => {
          await navigator.clipboard.writeText(w.id); setCopied(true); setTimeout(() => setCopied(false), 1800);
        }}>{copied ? <Check /> : <Copy />}</Button>
      </div>
      <WorkspaceSetup />
    </div>
    {w.plan && <section data-setting="Sharing defaults" className="settings-section">
      <h2>Sharing defaults</h2>
      <div className="settings-card settings-rows">
        {w.owner && <div className="flex flex-wrap items-center justify-between gap-2">
          <span>Workspace default</span>
          <SelectField label="Workspace default" roundedMenu size="sm" value={w.defaultSharing} options={visibilityOptions}
            onChange={audience => change("sharingDefault", { audience })} />
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>My new projects and Atoms</span>
          <SelectField label="My default" roundedMenu size="sm" value={w.mySharing}
            options={[{ value: "inherit", label: "Workspace default · " + (w.defaultSharing === "workspace" ? "Everyone" : "Only me") }, ...visibilityOptions]}
            onChange={audience => change("mySharing", { audience })} />
        </div>
        <p className="text-muted-foreground">Review access when you create a project or Atom. Existing access stays the same. Check task access in the composer before sending.</p>
      </div>
    </section>}
    <CloudApiKeys w={w} overview={overview} />
    <section className="settings-section" data-setting={action}>
      <h2>{action}</h2>
      <div className="settings-card grid justify-items-start gap-3 p-4">
        <p className="text-muted-foreground">{w.owner
          ? "Cancel your subscription and wait for all machines to stop first. Deleting permanently removes all members’ projects, Atoms and stopped machines."
          : "Stop your machines first. Your work becomes private and you’ll need a new invitation to return."}</p>
        {confirm === undefined ? <Button variant="outline" className="text-destructive" size="sm" onClick={() => setConfirm("")}>{action}</Button> :
          <form className="grid w-full gap-3" onSubmit={event => {
            event.preventDefault();
            if (confirm === w.name) change(w.owner ? "deleteWorkspace" : "leave", { confirm });
          }}>
            <label htmlFor="confirm-workspace">Type <strong className="select-all">{w.name}</strong> to confirm.</label>
            <Input required autoFocus id="confirm-workspace" value={confirm} onChange={e => setConfirm(e.target.value)} />
            <div className="flex justify-end gap-2">
              <Button variant="ghost" type="button" size="sm" onClick={() => setConfirm(undefined)}>Cancel</Button>
              <Button variant="destructive" size="sm" disabled={confirm !== w.name}>{action}</Button>
            </div>
          </form>}
      </div>
    </section>
  </>;
}

function Usage({ w, minutes }: { w: Team; minutes: number }) {
  const used = Math.ceil(w.used / 60);
  const reserved = Math.ceil(w.reserved / 60);
  return <section className="settings-section" data-setting="Machine minutes">
    <h2>Machine minutes</h2>
    <div className="settings-card settings-rows tabular-nums">
      <div className="grid gap-3">
        <p><strong className="text-xl font-medium">{used.toLocaleString()}</strong> of {minutes.toLocaleString()} used</p>
        <div className="flex h-2 overflow-hidden rounded-full bg-muted">
          <div className="bg-foreground" style={{ width: used / minutes * 100 + "%" }} />
          <div className="bg-foreground/30" style={{ width: (reserved - used) / minutes * 100 + "%" }} />
        </div>
        <p className="text-muted-foreground">{(reserved - used).toLocaleString()} reserved · {Math.max(0, minutes - reserved).toLocaleString()} available</p>
      </div>
      <p>One minute on a 4 GB machine uses one machine minute. The 8, 16 and 32 GB sizes use 2, 4 and 12 minutes respectively. Stopping a machine releases unused minutes.</p>
      {w.expires && <p>Current period ends {new Date(w.expires * 1000).toLocaleDateString()}.</p>}
    </div>
  </section>;
}
