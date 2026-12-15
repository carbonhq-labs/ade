import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Users } from "lucide-react";
import { Dialog as Primitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { looksSecret } from "@/lib/wake";
import { loadOverview, openCloudTask, request, type Machine, type Overview, type Project, type Workspace } from "@/lib/workspaceCloud";
import { providers } from "./Connections";
import { area, CrewDrafts, type Draft, type Execute } from "./CrewDrafts";

type Props = { workspace: string; m: Machine; overview: Overview; working?: boolean };
type Item = Draft & {
  id: string; position: number; state: string; report?: string; question?: string;
  answer?: string; machine?: string; error?: string; decisionId?: string;
};
type View = {
  owner: boolean; plan?: { state: string; tasks?: Draft[]; error?: string }; tasks: Item[];
  report?: { state: string }; busy: boolean; writerWeight?: number; writerSize?: string; readerModel?: string;
};
const terminal = ["Completed", "Failed", "Blocked", "Interrupted", "Cancelled"];
const sleeping = "Queued readers and answers wait for you to resume their original machine. New writers can start while the parent sleeps.";

function safe(text: string) {
  return looksSecret(text) ? "Hidden because it may contain a secret." : text;
}

export function CloudCrew(props: Props) {
  const { overview, workspace, m } = props;
  if (!("delegation" in overview && overview.delegation) || !m.project || overview.compute === false ||
    overview.local || overview.demo || overview.preview) return null;
  const w = overview.workspaces.find(w => w.id === workspace);
  const project = w?.projects.find(p => p.id === m.project && !p.archived);
  if (!w || !project) return null;
  return <CrewDialog key={[workspace, m.id, m.creator, m.project, overview.user.id].join(":")} {...props} w={w} project={project} />;
}

function CrewDialog({ w, project, m, overview, working }: Props & { w: Workspace; project: Project }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>();
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [creating, setCreating] = useState<boolean>();
  const [revision, setRevision] = useState(0);
  const attempts = useRef(new Map<string, string>());
  const workspace = w.id;
  const id = m.id;
  const owner = view?.owner && m.creator === overview.user.id;
  const running = m.state === "running";
  const provider = providers[m.modelProvider]?.label ?? m.modelProvider;
  const parent = overview.sizes.find(s => s.id === m.size);
  const model = overview.versions?.[m.modelProvider];
  const github = overview.versions?.github;
  const consent = parent && model ? { model, github, size: m.size, weight: parent.weight } : undefined;

  useEffect(() => {
    if (!open || pending) return;
    let live = true;
    let timer: number;
    async function list() {
      if (document.hidden) {
        timer = window.setTimeout(list, 2500);
        return;
      }
      try {
        const next = await request<View>("crewList", { workspace, id });
        if (!live) return;
        setView(next);
        timer = window.setTimeout(list, next.busy ? 2500 : 10000);
      } catch (e) {
        if (!live) return;
        setView(undefined);
        setError(e instanceof Error ? safe(e.message) : "Couldn’t load the crew.");
      }
    }
    void list();
    return () => { live = false; clearTimeout(timer); };
  }, [workspace, id, open, pending, refresh]);

  const execute: Execute = async (action, data, writerWeight) => {
    if (!view || !owner || pending || (!consent && action !== "crewCancel")) return;
    setPending(action);
    setError("");
    const body = { workspace, id, ...data, ...(action !== "crewCancel" && { consent: { ...consent, writerWeight } }) };
    const key = JSON.stringify([action, body, view.tasks.map(t => t.id)]);
    const requestId = attempts.current.get(key) ?? crypto.randomUUID();
    attempts.current.set(key, requestId);
    try {
      const next = await request<View>(action, action === "crewCancel" ? body : { ...body, requestId });
      attempts.current.delete(key);
      setView(next);
      if (action === "crewStart" || action === "crewPlan") setCreating(undefined);
      if (action === "crewPlan") setRevision(n => n + 1);
    } catch (e) {
      setError(e instanceof Error ? safe(e.message) : "Couldn’t confirm the change. Check the tasks before retrying.");
      setRefresh(n => n + 1);
    } finally {
      setPending("");
    }
  };
  async function openWriter(machine: string) {
    setPending("openWriter");
    setError("");
    try {
      const fresh = await loadOverview();
      if (fresh.user.id !== overview.user.id || !fresh.workspaces.find(w => w.id === workspace)?.machines.some(m => m.id === machine)) {
        throw new Error("This writer is no longer available.");
      }
      setOpen(false);
      openCloudTask.emit(machine);
    } catch (e) {
      setError(e instanceof Error ? safe(e.message) : "Couldn’t open the writer.");
    } finally {
      setPending("");
    }
  }
  const tasks = view?.tasks ?? [];
  const plan = owner ? view?.plan : undefined;
  const ready = plan?.state === "Ready" ? plan.tasks : undefined;
  const editing = owner && !view?.busy && (!tasks.length || (creating ?? !!ready));
  const done = tasks.filter(t => t.state === "Completed").length;
  const report = owner ? view?.report?.state : undefined;
  const canReport = owner && running && !view?.busy && !view?.report && !!done && tasks.every(t => terminal.includes(t.state));
  const taskIds = tasks.map(t => t.id);
  return <Dialog open={open} onOpenChange={next => {
    setOpen(next);
    setView(undefined);
    setError("");
    setCreating(undefined);
  }}>
    <Primitive.Trigger asChild>
      <Button variant="outline" size={running ? "sm" : "xs"}><Users />Crew</Button>
    </Primitive.Trigger>
    <DialogContent showClose={!pending} dismissible={!pending}
      className="flex max-h-[90dvh] w-[94vw] max-w-xl flex-col gap-0 overflow-hidden p-0 text-ui wrap-anywhere select-text motion-reduce:animate-none">
      <div className="flex items-center gap-2 border-b py-4 pr-12 pl-5">
        <Users className="size-4 shrink-0" />
        <DialogTitle className="text-sm">Crew</DialogTitle>
        <DialogDescription className="truncate">{m.name}</DialogDescription>
      </div>
      {error && <div role="alert" className="flex items-center justify-between gap-2 border-b px-5 py-2 text-destructive">
        {error}
        <Button variant="outline" className="text-foreground" size="xs"
          onClick={() => { setError(""); setRefresh(n => n + 1); }}>Refresh</Button>
      </div>}
      {!view && !error && <p role="status" className="p-5 text-muted-foreground">Loading crew…</p>}
      {view && <div className="min-h-0 overflow-y-auto overscroll-contain p-5">
        <fieldset disabled={!!pending} className="grid min-w-0 gap-4">
        {owner && !running && <p className="rounded-lg bg-muted/50 p-3">Resume the parent to plan, start a batch or send reports. {sleeping}</p>}
        {plan && !ready && <p role="status">Plan · {plan.state}{plan.error && ` · ${safe(plan.error)}`}</p>}
        {editing ? <>
          {!!tasks.length && <Button size="xs" variant="outline" className="justify-self-start"
            onClick={() => setCreating(false)}>Back to results</Button>}
          <CrewDrafts key={ready ? `plan:${revision}` : "manual"} w={w} project={project} m={m} overview={overview}
            initial={ready} working={working ?? !!(m.lease?.working || m.lease?.waiting)} provider={provider}
            execute={execute} enabled={!!consent} replacing={!!tasks.length} />
        </> : tasks.length ? <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-medium tabular-nums" role="status">{done} of {tasks.length} completed</h3>
            {owner && !view.busy && <Button size="xs" variant="outline"
              onClick={() => setCreating(true)}>{ready ? "Review plan" : "New batch"}</Button>}
          </div>
          <ol className="divide-y rounded-xl ring-1 ring-border">
            {tasks.map(task => <Task key={`${task.id}:${task.decisionId ?? ""}`} task={task} owner={!!owner} enabled={!!consent}
              destination={overview.artifacts ? { workspace, machine: id } : undefined}
              execute={execute} weight={view.writerWeight} inspect={openWriter} />)}
          </ol>
          {owner && <p className="text-xs text-muted-foreground empty:hidden">
            {view.readerModel && `Readers: ${safe(view.readerModel)}. `}
            {view.writerSize && `Writers: ${view.writerSize} at ${view.writerWeight}× each. `}
            {running && view.busy && sleeping}
          </p>}
          {report && <p role="status">Reports · {report}</p>}
          {canReport && <ShareReports key={taskIds.join(":")} enabled={!!consent}
            send={() => execute("crewReport", { taskIds })} />}
        </> : !owner && <p className="text-muted-foreground">No crew tasks yet.</p>}
        </fieldset>
      </div>}
      {owner && <div className="border-t px-5 py-3 text-xs text-muted-foreground">
        {pending ? <p role="status">Updating crew…</p> : consent ?
          <p>Uses your {provider}{github && " and GitHub"} {github ? "connections" : "connection"}. The parent uses {w.name} minutes at {consent.weight}×. You pay for model usage separately.</p>
          : <p role="alert">{parent ? `Connect ${provider} in Settings to continue.` : "The parent machine size is unavailable."}</p>}
      </div>}
    </DialogContent>
  </Dialog>;
}

type Destination = { workspace: string; machine: string };

function SaveReport({ task, destination }: { task: Item; destination: Destination }) {
  const [requestId] = useState(() => crypto.randomUUID());
  const [state, setState] = useState<"ready" | "saving" | "saved">("ready");
  const [error, setError] = useState("");
  async function save() {
    setState("saving");
    setError("");
    try {
      const bytes = new TextEncoder().encode(`${task.title}\n\n${task.report}`);
      await request("artifactCreate", { ...destination, requestId, name: `Crew report ${task.position} (${task.id.slice(0, 8)}).txt`,
        content: btoa(String.fromCharCode(...bytes)) });
      setState("saved");
    } catch (e) {
      setError(e instanceof Error ? safe(e.message) : "Couldn’t save this report.");
      setState("ready");
    }
  }
  return <div className="mt-2">
    {state === "saved" ? <span role="status" className="text-muted-foreground">Saved privately in Artifacts</span> :
      <Button size="xs" variant="outline" disabled={state === "saving"} onClick={save}>Save private artifact</Button>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </div>;
}

function Task({ task, owner, enabled, execute, weight, inspect, destination }: {
  task: Item; owner: boolean; enabled: boolean; execute: Execute; weight?: number; inspect: (machine: string) => void;
  destination?: Destination;
}) {
  const [answer, setAnswer] = useState("");
  const writer = task.mode === "writer";
  const decision = task.state === "Decision";
  const target = { task: task.id, ...(decision && { decisionId: task.decisionId }) };
  return <li className="grid min-w-0 gap-2 p-3">
    <div className="flex flex-wrap items-start gap-2">
      <div className="mr-auto min-w-0 flex-[1_1_12rem]">
        <h4 className="font-medium">{task.position}. {safe(task.title)}</h4>
        <p className="text-xs text-muted-foreground">{writer ? "Writer" : "Reader"}
          {!!task.dependsOn?.length && ` · Depends on ${task.dependsOn.join(", ")}`}</p>
      </div>
      <span className="flex items-center gap-1.5 rounded-md bg-muted px-2 py-0.5 text-xs font-medium">
        {task.state === "Decision" && <span className="size-1.5 rounded-full bg-(--accent-thinking)" />}
        {task.state === "Running" && <span className="size-1.5 rounded-full bg-(--accent-command)" />}
        {["Failed", "Interrupted", "Blocked"].includes(task.state) && <span className="size-1.5 rounded-full bg-destructive" />}
        {task.state}
      </span>
    </div>
    {owner && <>
      {task.prompt && <details>
        <summary className="cursor-pointer text-xs text-muted-foreground">Instructions</summary>
        <p className="mt-1 whitespace-pre-wrap">{safe(task.prompt)}</p>
        {task.paths?.map((path, i) => <p key={i} className="font-mono text-xs">{safe(path)}</p>)}
      </details>}
      {task.error && <p className="text-destructive">{safe(task.error)}</p>}
      {task.report && <details>
        <summary className="cursor-pointer font-medium">Report</summary>
        <p className="mt-1 whitespace-pre-wrap">{safe(task.report)}</p>
        {destination && !looksSecret(task.report) && !looksSecret(task.title) && <SaveReport task={task} destination={destination} />}
      </details>}
      {task.question && <p className="whitespace-pre-wrap">{safe(task.question)}</p>}
      {task.answer && <p className="whitespace-pre-wrap text-muted-foreground">Your answer: {safe(task.answer)}</p>}
      {decision && <textarea className={area} rows={2} aria-label={`Answer task ${task.position}`} maxLength={2000}
        placeholder="Reply to continue this task" value={answer} onChange={e => setAnswer(e.target.value)} />}
      {decision && looksSecret(answer) && <p role="alert">Remove any secrets from your answer.</p>}
      <div className="flex flex-wrap items-center justify-end gap-2 empty:hidden">
        {writer && task.machine && <Button size="xs" variant="outline" className="mr-auto"
          onClick={() => inspect(task.machine!)}>Open writer<ArrowUpRight /></Button>}
        {["Waiting", "Queued", "Decision"].includes(task.state) && <Button size="xs" variant="ghost"
          disabled={decision && !task.decisionId} onClick={() => execute("crewCancel", target)}>Cancel task</Button>}
        {decision && <Button size="sm" disabled={!enabled || !task.decisionId || !answer.trim() || looksSecret(answer)}
          onClick={() => execute("crewAnswer", { ...target, answer: answer.trim() }, writer ? weight : undefined)}>Send answer</Button>}
      </div>
    </>}
  </li>;
}

function ShareReports({ enabled, send }: { enabled: boolean; send: () => void }) {
  const [confirmed, setConfirmed] = useState(false);
  return <div className="grid gap-2">
    <label className="flex items-start gap-2">
      <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
      Share private reports with the parent agent. Everyone who can read the parent conversation now or in the future will see them.
    </label>
    <Button size="sm" className="justify-self-end" disabled={!enabled || !confirmed} onClick={send}>Send reports to parent</Button>
  </div>;
}
