import { sizeAllowed } from "@/lib/taskOptions";
import { useEffect, useRef, useState } from "react";
import { cloudProviders, type CloudProvider } from "@/lib/cloudAccounts";
import { providers as connections } from "./Connections";
import { useSetupReview } from "./SetupReview";
import { Cloud, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { request, useCloudAccount, type Overview, type Provider, type Workspace } from "@/lib/workspaceCloud";

type Copy = { name: string; prompt: string };
type Job = Copy & {
  id: string; runner: string; creator: string; atom: string | null; project?: string; harness: string; provider: string;
  state: "Pending" | "Active" | "Paused"; due: number; interval: number; cap: number; size: string;
  setupVersion?: number; history: { started: number; state: string }[];
};
function agentLabel(agent: string, provider: string) {
  return (cloudProviders[agent as CloudProvider]?.name ?? agent) + " · " + (connections[provider as Provider]?.label ?? provider);
}
const time = (stamp: number) => new Date(stamp * 1000).toLocaleString();
const cadence = [
  { value: 900, label: "Every 15 minutes" }, { value: 3600, label: "Hourly" },
  { value: 21600, label: "Every 6 hours" }, { value: 86400, label: "Daily" }, { value: 604800, label: "Weekly" },
];

export function SharedAutomations({ copy }: { copy?: Copy }) {
  const { w, overview, ready } = useCloudAccount();
  const [open, setOpen] = useState("");
  if (!ready || !w || !overview) return null;
  const key = overview.user.id + "/" + w.id;
  return <>
    <Button size="sm" variant="outline" className="rounded-full transition-colors active:scale-none! active:translate-none!"
      onClick={() => setOpen(key)}><Cloud />{copy ? "Share a copy" : "Workspace automations"}</Button>
    <Dialog open={open === key} onOpenChange={show => { if (!show) setOpen(""); }}>
      {open === key && <Schedules key={key} w={w} overview={overview} copy={copy} />}
    </Dialog>
  </>;
}

function Schedules({ w, overview, copy }: { w: Workspace; overview: Overview; copy?: Copy }) {
  const me = overview.user.id;
  const [creating, setCreating] = useState(!!copy);
  const [jobs, setJobs] = useState<Job[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState("");
  const generation = useRef(0);
  const person = (id: string) => w.members.find(m => m.id === id)?.name ?? "Former member";
  useEffect(() => {
    if (busy || creating) return;
    const current = ++generation.current;
    let timer: number;
    async function refresh() {
      try {
        const list = await request<Job[]>("scheduleList", { workspace: w.id });
        if (generation.current === current) setJobs(list);
      } catch (e) {
        if (generation.current === current) setError(String(e));
      }
      if (generation.current === current) timer = window.setTimeout(refresh, 5000);
    }
    void refresh();
    return () => { generation.current++; clearTimeout(timer); };
  }, [busy, creating, w.id]);
  async function act(action: string, values: object) {
    setBusy(true);
    setError("");
    try {
      await request("schedule" + action, { workspace: w.id, ...values });
      setCreating(false);
      setDeleting("");
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return <DialogContent aria-describedby={undefined} className="max-h-[85dvh] w-[92vw] max-w-xl overflow-auto text-ui [&_button]:rounded-full [&_button]:transition-colors [&_button:active]:scale-none! [&_button:active]:translate-none!">
    <DialogTitle>{creating ? "New workspace automation" : "Workspace automations"}</DialogTitle>
    <p className="text-muted-foreground">Everyone in {w.name} can see the instructions and run history. Runs use the runner’s connection and your workspace minutes.</p>
    <fieldset disabled={busy} className="min-w-0">
      {creating ? <Editor w={w} overview={overview} copy={copy} cancel={() => { setError(""); setCreating(false); }}
        create={values => void act("Create", values)} /> : <>
        <Button size="sm" onClick={() => { setError(""); setCreating(true); }}><Plus />New automation</Button>
        {!jobs?.length && <p className="py-6 text-center text-muted-foreground">{jobs ? "No workspace automations yet." : "Loading…"}</p>}
        {jobs?.map(job => {
          const runner = job.runner === me;
          const project = w.projects.find(p => p.id === job.project);
          const manage = w.owner || runner || job.creator === me;
          const action = (name: string) => void act(name, { id: job.id });
          return <section key={job.id} className="mt-4 grid gap-2 border-t border-border pt-4">
            <h3 className="break-words font-medium">{job.name} · {job.state}</h3>
            <p className="whitespace-pre-wrap break-words">{job.prompt}</p>
            <div className="text-muted-foreground">
              <p>Created by {person(job.creator)} · Runs as {person(job.runner)}</p>
              <p>{job.atom ? w.machines.find(m => m.id === job.atom)?.name ?? "Cloud Atom" : `New ${job.size} task · ${agentLabel(job.harness, job.provider)}`}</p>
              {overview.projectSetup && !job.atom && job.project && <p>Project: {project?.name || project?.repo || "Unavailable"}
                {job.setupVersion != null && ` · Scheduled setup v${job.setupVersion}`}</p>}
              <p>{cadence.find(c => c.value === job.interval)?.label ?? `Every ${job.interval / 60} minutes`} · Up to {job.cap} per day (UTC)</p>
              {job.state === "Active" && <p>Next run {time(job.due)}</p>}
            </div>
            <div className="flex flex-wrap gap-2">
              {runner && job.state === "Active" && <Button size="sm" onClick={() => action("Run")}>Run now</Button>}
              {runner && job.state !== "Active" && <EnableSchedule w={w} job={job} overview={overview}
                enable={values => void act("Enable", { id: job.id, ...values })} />}
              {manage && job.state === "Active" && <Button variant="outline" size="sm" onClick={() => action("Pause")}>Pause</Button>}
              {manage && (deleting === job.id ? <>
                <Button variant="destructive" size="sm" onClick={() => action("Delete")}>Confirm deletion</Button>
                <Button variant="ghost" size="sm" onClick={() => setDeleting("")}>Cancel</Button>
              </> : <Button variant="ghost" size="sm" onClick={() => setDeleting(job.id)}>Delete</Button>)}
            </div>
            <details>
              <summary>Run history</summary>
              {!job.history.length && <p className="text-muted-foreground">No runs yet.</p>}
              {job.history.map((run, i) => <p key={i}>{time(run.started)} · {run.state}</p>)}
            </details>
          </section>;
        })}
      </>}
    </fieldset>
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </DialogContent>;
}

function EnableSchedule({ w, job, overview, enable }: {
  w: Workspace; job: Job; overview: Overview; enable: (values: object) => void;
}) {
  const needsSetup = !job.atom && overview.projectSetup && job.project;
  const project = needsSetup ? w.projects.find(p => !p.archived && p.id === job.project) : undefined;
  const { review, expectedSetup } = useSetupReview(w, project, overview.user.id, job.id);
  const blocked = !!needsSetup && expectedSetup === undefined;
  return <div className="grid min-w-0 gap-2">
    {needsSetup && (review ?? <p role="alert">This project is unavailable.</p>)}
    <Button size="sm" className="justify-self-start" disabled={blocked}
      onClick={() => !blocked && enable(needsSetup ? { expectedSetup } : {})}>
      {job.state === "Pending" ? "Accept and use my connection" : "Resume"}
    </Button>
  </div>;
}

function Editor({ w, overview, copy, create, cancel }: {
  w: Workspace; overview: Overview; copy?: Copy; create: (values: object) => void; cancel: () => void;
}) {
  const [runner, setRunner] = useState(overview.user.id);
  const [atom, setAtom] = useState("");
  const [project, setProject] = useState("");
  const [interval, setIntervalSeconds] = useState(86400);
  const [size, setSize] = useState(overview.sizes.find(s => sizeAllowed(w, s))?.id ?? "");
  const agents = Object.entries(overview.agents).flatMap(([agent, providers]) =>
    providers.map(provider => ({ value: agent + "/" + provider, label: agentLabel(agent, provider) })));
  const [agent, setAgent] = useState(agents[0]?.value);
  const atoms = w.machines.filter(m => m.kind === "atom" && m.creator === runner);
  const projects = w.projects.filter(p => !p.archived && (p.creator !== overview.user.id || p.creator === runner ||
    p.audience === "workspace" || (p.audience === "specific" && p.users.includes(runner))));
  const needsSetup = !atom && overview.projectSetup && project;
  const { review, expectedSetup } = useSetupReview(w, needsSetup ? projects.find(p => p.id === project) : undefined, overview.user.id, runner);
  const blocked = !!needsSetup && expectedSetup === undefined;
  return <form className="grid gap-3" onSubmit={event => {
    event.preventDefault();
    if (blocked) return;
    const { name, prompt, cap } = Object.fromEntries(new FormData(event.currentTarget));
    const [harness, provider] = agent.split("/");
    create({ name, prompt, runner, atom: atom || null, interval, cap: Number(cap), size, harness, provider,
      ...(needsSetup && { project, expectedSetup }) });
  }}>
    {copy && <p>The local automation stays unchanged. Review the copied instructions and choose a new schedule.</p>}
    <Input aria-label="Name" name="name" required maxLength={80} placeholder="Name" defaultValue={copy?.name} />
    <textarea aria-label="Instructions" name="prompt" required maxLength={12000} placeholder="Instructions" rows={4}
      defaultValue={copy?.prompt} className="resize-y rounded-lg border border-border bg-background p-3" />
    <label className="grid gap-1">Runner
      <SelectField label="Runner" value={runner} onChange={id => { setRunner(id); setAtom(""); setProject(""); }}
        options={w.members.map(m => ({ value: m.id, label: m.name + " · " + m.email }))} />
    </label>
    <SelectField label="Run destination" value={atom} onChange={id => { setAtom(id); setProject(""); }} options={[
      { value: "", label: "New Cloud task per run" }, ...atoms.map(m => ({ value: m.id, label: m.name })),
    ]} />
    {!atom && overview.projectSetup && <label className="grid gap-1">Project
      <SelectField label="Project" value={project} onChange={setProject}
        options={[{ value: "", label: "No project" }, ...projects.map(p => ({ value: p.id, label: p.name || p.repo }))]} />
      {project && <span className="text-xs text-muted-foreground">Each task uses this project’s setup and the runner’s environment.</span>}
    </label>}
    {needsSetup && (review ?? <p role="alert">This project is unavailable.</p>)}
    {!atom && <div className="grid grid-cols-2 gap-2">
      <SelectField label="Agent and connection" value={agent} options={agents} onChange={setAgent} />
      <SelectField label="Machine size" value={size} onChange={setSize}
        options={overview.sizes.filter(s => sizeAllowed(w, s)).map(s => ({ value: s.id, label: `${s.cpu} CPU · ${s.ram} GB · ${s.weight}× minutes` }))} />
    </div>}
    <div className="grid grid-cols-2 gap-2">
      <label className="grid gap-1">Frequency<SelectField label="Frequency" options={cadence} onChange={setIntervalSeconds} value={interval} /></label>
      <label className="grid gap-1">Daily limit (UTC)<Input type="number" name="cap" required min={1} max={96} defaultValue={1} /></label>
    </div>
    {runner !== overview.user.id && <p>The runner must accept before this schedule starts.</p>}
    <div className="flex justify-end gap-2">
      <Button type="button" variant="ghost" onClick={cancel}>Cancel</Button>
      <Button disabled={blocked}>{runner === overview.user.id ? "Create automation" : "Request acceptance"}</Button>
    </div>
  </form>;
}
