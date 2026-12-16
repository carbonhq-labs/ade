import { useState } from "react";
import { Atom, CalendarClock, Cloud, GitPullRequest, Pin, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Reviews } from "@/components/settings/Reviews";
import { organization } from "@/lib/taskOptions";
import { canPublish, hasPrivateWorkflows, isCloudConversation, loadOverview, openCloudTask, request, useCloudAccount, type Workspace, type Machine, type Overview } from "@/lib/workspaceCloud";
import { MachineControls, machineActivity } from "./MachineControls";
import { CloudCrew } from "./CloudCrew";
import { CloudArtifacts } from "./CloudArtifacts";
import { CloudActivity } from "./CloudActivity";
import { TaskDelivery } from "./TaskDelivery";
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

export function CloudTaskRows({ w, search, selected }: { w: Workspace; search: string; selected: string }) {
  const { overview } = useCloudAccount();
  const info = organization();
  const isolated = overview?.privateTasks;
  const tasks = w.machines.filter(m => isCloudConversation(m, overview) &&
    [m.name, ...m.labels?.folders ?? [], ...m.labels?.tags ?? []]
    .join(" ").toLowerCase().includes(search.trim().toLowerCase())).sort((a, b) => Number(!!info[b.id]?.pinned) - Number(!!info[a.id]?.pinned));
  if (!tasks.length && !isolated && (!overview?.taskActivity || search)) return null;
  return <section aria-label="Cloud tasks" className="mb-2 grid min-w-0 grid-cols-1 gap-px text-ui">
    <div className="flex min-w-0 items-center justify-between gap-1">
      <h3 className="truncate px-2 py-1 text-xs text-muted-foreground">{w.name} · {overview?.hosted ? "Private Boat" : isolated ? "Sandbox" : "Cloud"}</h3>
      {overview && <CloudActivity w={w} overview={overview} compact />}
    </div>
    {isolated && <NewWorkerTask key={`${overview.user.id}:${w.id}`} w={w} overview={overview} />}
    {overview && hasPrivateWorkflows(overview) && w.plan && <PrivateWorkflows key={`workflows:${overview.user.id}:${w.id}`} w={w} overview={overview} />}
    {tasks.map(m => <button key={m.id} type="button" className="flex min-w-0 items-center gap-2 rounded-full px-2 py-1.5 text-left hover:bg-sidebar-accent/50 aria-pressed:bg-sidebar-accent"
      aria-pressed={m.id === selected} onClick={() => openCloudTask.emit(m.id)}>
      {m.kind === "atom" ? <Atom aria-label="Private Atom" className="size-3.5 shrink-0" /> :
        info[m.id]?.pinned ? <Pin className="size-3.5 shrink-0" /> : <Cloud className="size-3.5 shrink-0" />}
      <span className={`mr-auto truncate ${m.unread ? "font-semibold" : ""}`}>{m.name}</span>
      {!!m.unread && <span aria-label={`${m.unread} unread updates`} className="rounded-full bg-muted px-1.5 text-xs tabular-nums">{m.unread}</span>}
      {m.pull && <span className="shrink-0 text-xs text-muted-foreground">#{m.pull.number} · {m.pull.status}</span>}
      {m.state !== "running" && <span className="text-xs text-muted-foreground">{m.state}</span>}
      {overview?.lifecycle && m.state === "running" && (m.lease?.waiting || m.lease?.working || m.lease?.job) &&
        <span className="shrink-0 text-xs text-muted-foreground">{m.lease.waiting ? "Waiting" : m.lease.working ? "Working" : "Job"}</span>}
    </button>)}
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
  if (overview.privateTasks) return <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col px-5 py-4 text-ui">
    <Conversation key={m.id} full workspace={w.id} m={m} overview={overview} close={close}
      access={<span className="text-xs text-muted-foreground">{overview.hosted ? m.kind === "atom" ? "Private Atom · Boat" : "Private · Boat" : "Private · Sandbox"}</span>} />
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
