import { useState } from "react";
import { Atom, CalendarClock, Cloud, GitPullRequest, Pin, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SelectField } from "@/components/ui/select-field";
import { Reviews } from "@/components/settings/Reviews";
import { organization } from "@/lib/taskOptions";
import {
  canPublish, hasHostedDelivery, hasPrivateWorkflows, hasTaskAccess, isCloudConversation, loadOverview,
  openCloudTask, request, selectWorkspace, useCloudAccount, type Workspace, type Machine, type Overview,
} from "@/lib/workspaceCloud";
import { ThreadContent } from "@/components/sidebar/ThreadContent";
import { matchesThread, type ThreadView } from "@/hooks/useThreadView";
import { AGENT_NAMES } from "@/lib/model";
import type { Harness } from "@/types/events";
import { MachineControls, machineActivity } from "./MachineControls";
import { CloudCrew } from "./CloudCrew";
import { CloudArtifacts } from "./CloudArtifacts";
import { CloudActivity } from "./CloudActivity";
import { TaskDelivery } from "./TaskDelivery";
import { HostedTaskControls } from "./HostedTaskControls";
import { Access, Conversation } from "./Workspace";
import { NewWorkerTask } from "./WorkerComposer";
import { Schedules } from "./SharedAutomations";

function PrivateWorkflows({ w, overview }: { w: Workspace; overview: Overview }) {
  const [view, setView] = useState<"automations" | "reviews">();
  return <>
    <NewWorkerTask w={w} overview={overview} atom />
    <Button variant="ghost" size="sm" className="justify-start rounded-full" onClick={() => setView("automations")}>
      <CalendarClock />Automations
    </Button>
    <Button variant="ghost" size="sm" className="justify-start rounded-full" onClick={() => setView("reviews")}>
      <GitPullRequest />Private reviews
    </Button>
    <Dialog open={!!view} onOpenChange={show => { if (!show) setView(undefined); }}>
      {view === "automations" && <Schedules w={w} overview={overview} />}
      {view === "reviews" && <DialogContent className="max-h-[90dvh] w-[92vw] max-w-xl grid-cols-[minmax(0,1fr)] gap-3 overflow-auto text-ui motion-reduce:animate-none">
        <div className="grid gap-1 pe-6">
          <DialogTitle>Private reviews</DialogTitle>
          <DialogDescription>Read pull requests with your GitHub connection. Findings stay in Carbon.</DialogDescription>
        </div>
        <Reviews w={w} overview={overview} />
      </DialogContent>}
    </Dialog>
  </>;
}

export function CloudTaskRows({ w, search, selected, threads }: {
  w: Workspace; search: string; selected: string; threads?: ThreadView;
}) {
  const { overview } = useCloudAccount();
  const labels = threads?.grouping.labels ?? organization();
  const filter = threads?.filter ?? "All";
  const isolated = overview?.privateTasks;
  const hosted = hasHostedDelivery(overview);
  const manage = !hosted || w.owner;
  const workspaces = hosted && overview?.workspaces.filter(item => hasTaskAccess(item, overview));
  const tasks = w.machines.filter(m => isCloudConversation(m, overview, w) &&
    (filter === "Unread" ? !!m.unread : matchesThread(filter, { pinned: !!labels[m.id]?.pinned },
      m.lease?.working ? "in_progress" : "idle", !!m.lease?.waiting)) &&
    [m.name, ...m.labels?.folders ?? [], ...m.labels?.tags ?? []]
    .join(" ").toLowerCase().includes(search.trim().toLowerCase())).sort((a, b) => Number(!!labels[b.id]?.pinned) - Number(!!labels[a.id]?.pinned));
  if (!tasks.length && !isolated && (!overview?.taskActivity || search)) return null;
  return <section aria-label="Cloud tasks" className="mb-2 grid min-w-0 grid-cols-1 gap-px text-ui">
    <div className="flex min-w-0 items-center justify-between gap-1">
      {workspaces && workspaces.length > 1 ?
        <SelectField label="Switch workspace" size="sm" variant="ghost" value={w.id} onChange={selectWorkspace}
          className="w-full text-xs text-muted-foreground" options={workspaces.map(item => ({
            value: item.id, label: `${item.name} · ${item.owner ? "Private Boat" : "Shared"}`,
          }))} /> :
        (threads?.grouping.groupBy !== "None" || hosted || isolated) && <h3 className="truncate px-2 py-1 text-xs text-muted-foreground">{w.name} · {!manage ? "Shared" : overview?.hosted ? "Private Boat" : isolated ? "Sandbox" : "Cloud"}</h3>}
      {manage && overview && <CloudActivity w={w} overview={overview} compact />}
    </div>
    {manage && isolated && <NewWorkerTask key={`${overview.user.id}:${w.id}`} w={w} overview={overview} />}
    {manage && overview && hasPrivateWorkflows(overview) && w.plan && <PrivateWorkflows key={`workflows:${overview.user.id}:${w.id}`} w={w} overview={overview} />}
    {tasks.map(m => {
      const project = w.projects.find(p => p.id === m.project);
      const pinned = labels[m.id]?.pinned;
      const title = <>
        {m.kind === "atom" && <Atom aria-label="Private Atom" className="size-3.5 shrink-0" />}
        <span className={`mr-auto truncate ${m.unread ? "font-semibold" : ""}`}>{m.name}</span>
        {!!m.unread && <span aria-label={`${m.unread} unread updates`} className="rounded-full bg-muted px-1.5 text-xs tabular-nums">{m.unread}</span>}
      </>;
      const pull = manage && m.pull && <span className="shrink-0 text-xs text-muted-foreground">#{m.pull.number} · {m.pull.status}</span>;
      const state = m.state !== "running" ? m.state : overview?.lifecycle &&
        (m.lease?.waiting ? "Waiting" : m.lease?.working ? "Working" : m.lease?.job ? "Job" : null);
      const status = state && <span className="shrink-0 text-xs text-muted-foreground">{state}</span>;
      return <button key={m.id} type="button"
        className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sidebar-foreground/80 hover:bg-sidebar-accent/50 aria-pressed:bg-sidebar-accent aria-pressed:text-sidebar-accent-foreground"
        aria-pressed={m.id === selected} onClick={() => openCloudTask.emit(m.id)}>
        {threads?.density === "Detailed" ? <ThreadContent name={project?.name || project?.repo.split("/").pop() || w.name}
          harness={Object.hasOwn(AGENT_NAMES, m.harness) ? m.harness as Harness : undefined} machine="Carbon Cloud"
          pinned={pinned} title={title} status={status} pull={pull} />
          : <>{pinned ? <Pin className="size-3.5 shrink-0" /> : m.kind !== "atom" && <Cloud className="size-3.5 shrink-0" />}{title}{pull}{status}</>}
      </button>;
    })}
  </section>;
}

export function CloudTaskChat({ w, m, overview, close }: { w: Workspace; m: Machine; overview: Overview; close: () => void }) {
  const user = overview.user.id;
  const project = w.projects.find(p => p.id === m.project);
  const delivery = canPublish(overview) && m.kind === "task" && m.creator === user && m.audience === "private" && project?.repo
    ? <TaskDelivery workspace={w.id} id={m.id} repo={project.repo} running={m.state === "running"} /> : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sharing, setSharing] = useState(false);
  const hosted = hasHostedDelivery(overview);
  if (hosted && !isCloudConversation(m, overview, w)) return null;
  if (overview.privateTasks) return <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-5 py-4 text-ui">
    <Conversation key={`${user}:${w.id}:${m.id}:${w.owner ? "" : m.handoff?.grant}`} full workspace={w.id} m={m} overview={overview} close={close}
      access={hosted && m.kind === "task" ? <HostedTaskControls w={w} overview={overview} m={m} /> :
        <span className="text-xs text-muted-foreground">{overview.hosted ? m.kind === "atom" ? "Private Atom · Boat" : "Private · Boat" : "Private · Sandbox"}</span>} />
  </div>;
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  const act = (action: string, data?: object) => run(async () => {
    await request(action, { workspace: w.id, id: m.id, ...data });
    setSharing(false);
    await loadOverview();
  });
  return <fieldset disabled={busy} className="mx-auto flex min-h-0 min-w-0 [&_button]:rounded-full! w-full max-w-3xl flex-1 flex-col gap-3 px-5 py-4 text-ui">
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {sharing ? <Access w={w} item={m} close={() => setSharing(false)} save={(audience, users) =>
      act("share", { audience: audience === "specific" && !users.length ? "private" : audience, users })} /> :
      m.state === "running" ? <Conversation key={m.id} full workspace={w.id} m={m} overview={overview} close={close} access={<>
        {delivery}
        {user === m.creator && <Button variant="outline" size="sm" onClick={() => setSharing(true)}><Users />Access</Button>}
        <Button size="sm" variant="outline" onClick={() => act("stop")}>Stop machine</Button>
      </>} /> : <div className="m-auto grid justify-items-center gap-3"><Cloud /><h2>{m.name}</h2>
        <p className="text-muted-foreground">{m.needsKey ? "Waiting for the owner’s model connection." : "Machine " + m.state}</p>
        {overview.lifecycle && machineActivity(m) && <p className="text-muted-foreground">{machineActivity(m)}</p>}
        {delivery}
        {m.state === "stopped" && <>
          <CloudActivity w={w} overview={overview} m={m} />
          <CloudArtifacts w={w} overview={overview} m={m} />
          <CloudCrew workspace={w.id} m={m} overview={overview} />
          <MachineControls workspace={w.id} m={m} overview={overview} />
        </>}
        {m.state === "stopped" && !m.needsKey && <Button onClick={() => act("resume")}>Resume machine</Button>}
        <Button variant="ghost" onClick={close}>Back to tasks</Button></div>}
  </fieldset>;
}
