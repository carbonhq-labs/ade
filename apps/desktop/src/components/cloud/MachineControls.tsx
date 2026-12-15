import { useEffect, useState } from "react";
import { Monitor, Terminal } from "lucide-react";
import { Dialog as Primitive, Tabs } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { loadOverview, request, type Job, type Machine, type Overview } from "@/lib/workspaceCloud";
import { MachineSetup, type NamedCommand } from "./MachineSetup";
import { MachineInspect } from "./MachineInspect";
import { ManagedHandoff } from "./ManagedHandoff";
import { MachinePreviews, PreviousChats } from "./MachinePreviews";

export function clock(seconds: number) {
  return new Date(seconds * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function awake(m: Machine) {
  const until = m.lease?.awakeUntil;
  return until && until * 1000 > Date.now() ? `Awake until ${clock(until)}` : null;
}

export function machineActivity(m: Machine, includeAgent = true) {
  if (m.state !== "running") return m.lease?.reason;
  const lease = m.lease;
  return [
    includeAgent && (lease?.waiting ? "Waiting for input" : lease?.working && "Working"),
    lease?.job && "Job running", awake(m),
  ].filter(Boolean).join(" · ");
}

type Props = { workspace: string; m: Machine; overview: Overview };

export function MachineControls({ workspace, m, overview }: Props) {
  const [open, setOpen] = useState(false);
  const jobs = overview.lifecycle && overview.jobs && !overview.local && !overview.demo && !overview.preview;
  const setup = overview.projectSetup && m.project;
  const running = m.state === "running";
  const keepAwake = running && overview.lifecycle;
  const owner = m.creator === overview.user.id;
  const privateWorker = m.project && overview.compute && !overview.local && !overview.demo && !overview.preview;
  const ports = privateWorker && overview.portPreviews;
  const inspect = privateWorker && overview.inspection && owner && running;
  const repo = privateWorker && overview.handoff && running && owner && m.kind === "task" && m.harness !== "pi" && m.audience === "private" &&
    overview.workspaces.find(w => w.id === workspace)?.projects.find(p => p.id === m.project)?.repo;
  if (overview.compute === false || !(ports || (owner && (setup || jobs || keepAwake || inspect || repo)))) return null;
  const history = (commands: NamedCommand[]) => jobs && <Jobs workspace={workspace} id={m.id} running={running} commands={commands} />;
  const panels = [
    ...(owner ? [{ label: "Overview", content: <>
      {keepAwake && <KeepAwake workspace={workspace} m={m} />}
      {setup ? <MachineSetup key={m.id} workspace={workspace} id={m.id} atom={m.kind === "atom"} running={running}>{history}</MachineSetup> : history([])}
    </> }] : []),
    ...(inspect ? [{ label: "Inspect", content: <MachineInspect workspace={workspace} id={m.id} /> }] : []),
    ...(ports || inspect ? [{ label: "Previews", content: <MachinePreviews workspace={workspace} id={m.id} owner={owner}
      running={running} inspect={!!inspect} ports={!!ports} /> }] : []),
    ...(repo ? [{ label: "Handoff", content: <>
      <ManagedHandoff workspace={workspace} id={m.id} repo={repo} harness={m.harness} />
      <PreviousChats workspace={workspace} id={m.id} />
    </> }] : []),
  ];
  return <Dialog open={open} onOpenChange={setOpen}>
    <Primitive.Trigger asChild>
      <Button variant="outline" size={running ? "sm" : "xs"}>
        {!owner ? <><Monitor />Previews</> : running || setup ? <><Monitor />Machine</> : <><Terminal />Jobs</>}
      </Button>
    </Primitive.Trigger>
    <DialogContent onEscapeKeyDown={e => { if (e.target instanceof Element && e.target.closest(".xterm")) e.preventDefault(); }}
      className={`max-h-[90dvh] w-[94vw] ${panels.length > 1 ? "max-w-3xl" : "max-w-lg"} grid-cols-1 overflow-y-auto text-ui wrap-anywhere select-text motion-reduce:animate-none`}>
      <header className="grid gap-1 pr-7">
        <DialogTitle>{!owner ? "Shared previews" : running || setup ? jobs ? "Machine and jobs" : "Machine" : "Job history"}</DialogTitle>
        <DialogDescription>{m.name}</DialogDescription>
      </header>
      {panels.length === 1 ? panels[0].content : <Tabs.Root key={`${m.id}:${m.state}:${m.audience}:${owner}`} defaultValue="Overview" className="grid min-w-0 grid-cols-1 gap-4">
        <Tabs.List aria-label="Machine tools" className="flex gap-4 overflow-x-auto border-b border-border">
          {panels.map(({ label }) => <Tabs.Trigger key={label} value={label}
            className="border-b-2 border-transparent pb-2 font-medium text-muted-foreground hover:text-foreground focus-visible:outline-offset-[-2px] data-[state=active]:border-foreground data-[state=active]:text-foreground">{label}</Tabs.Trigger>)}
        </Tabs.List>
        {panels.map(({ label, content }) => <Tabs.Content key={label} value={label} className="grid min-w-0 grid-cols-1 gap-4 data-[state=inactive]:hidden">{content}</Tabs.Content>)}
      </Tabs.Root>}
    </DialogContent>
  </Dialog>;
}

function KeepAwake({ workspace, m }: Pick<Props, "workspace" | "m">) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = awake(m);
  async function toggle() {
    setBusy(true);
    setError("");
    try {
      await request("keepAwake", { workspace, id: m.id, enabled: !active });
      await loadOverview();
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return <section className="grid gap-1.5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-medium">{active || "Automatic sleep"}</h3>
      <Button variant="outline" size="sm" disabled={busy} onClick={toggle}>{active ? "Allow sleep" : "Keep awake"}</Button>
    </div>
    <p className="text-xs text-muted-foreground">Keep this machine awake for up to 4 hours at normal rates. Your workspace allowance still applies.</p>
    {error && <p role="alert" className="text-destructive">{error}</p>}
  </section>;
}

const activeJob = (job: Job) => job.state === "starting" || job.state === "running";
const stateLabel: Record<Job["state"], string> = {
  starting: "Starting", running: "Running", failed: "Failed", cancelled: "Cancelled",
  interrupted: "Interrupted", succeeded: "Succeeded", timed_out: "Timed out",
};

type Start = { command: string; timeout: number } | { repo: string; name: string };

async function startIdentity(workspace: string, id: string, start: Start) {
  const parts = "name" in start ? [start.repo, start.name] : [start.command, start.timeout];
  const input = JSON.stringify([import.meta.env.VITE_CARBON_CLOUD_URL, workspace, id, ...parts]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const key = "carbon.jobStart." + btoa(String.fromCharCode(...new Uint8Array(hash)));
  const requestId = localStorage.getItem(key) || crypto.randomUUID();
  localStorage.setItem(key, requestId);
  return { key, requestId };
}

function Jobs({ workspace, id, running, commands }: { workspace: string; id: string; running: boolean; commands: NamedCommand[] }) {
  const [jobs, setJobs] = useState<Job[]>();
  const [command, setCommand] = useState("");
  const [minutes, setMinutes] = useState("60");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [uncertain, setUncertain] = useState<{ requestId: string } & Start>();
  const [refresh, setRefresh] = useState(0);
  const timeout = Number(minutes) * 60;
  const active = jobs?.some(activeJob);
  useEffect(() => {
    if (busy) return;
    let live = true;
    let timer: number;
    async function list() {
      try {
        const result = await request<{ jobs: Job[] }>("jobList", { workspace, id });
        if (!live) return;
        setJobs(result.jobs);
        if (result.jobs.some(activeJob)) timer = window.setTimeout(list, 5000);
      } catch (e) {
        if (live) setError(String(e));
      }
    }
    void list();
    return () => { live = false; clearTimeout(timer); };
  }, [workspace, id, busy, refresh]);
  async function change(action: Start | { job: string }) {
    setBusy(true);
    setError("");
    let attempt: Awaited<ReturnType<typeof startIdentity>> | undefined;
    try {
      if (!("job" in action)) attempt = await startIdentity(workspace, id, action);
      const result = attempt
        ? await request<{ jobs: Job[] }>("jobStart", { workspace, id, ...action, requestId: attempt.requestId })
        : await request<{ jobs: Job[] }>("jobCancel", { workspace, id, ...action });
      setJobs(result.jobs);
      if (attempt) {
        localStorage.removeItem(attempt.key);
        setUncertain(undefined);
        if ("command" in action) setCommand("");
      }
      void loadOverview().catch(() => {});
    } catch (e) {
      if (attempt && !("job" in action)) setUncertain({ requestId: attempt.requestId, ...action });
      setError(String(e));
    }
    finally { setBusy(false); }
  }
  return <fieldset disabled={busy} className="grid min-w-0 gap-3 border-t border-border pt-3">
    <div className="flex items-center justify-between">
      <h3 className="flex items-center gap-2 font-medium"><Terminal className="size-4" />Jobs</h3>
      <Button variant="ghost" size="xs" onClick={() => { setError(""); setRefresh(n => n + 1); }}>Refresh</Button>
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {uncertain && <p className="text-xs text-muted-foreground">Start unconfirmed for request <code>{uncertain.requestId}</code>. Check the history before retrying. Changing the command or timeout starts a separate job.</p>}
    {!jobs && !error && <p role="status">Loading jobs…</p>}
    {running && jobs && !active && <>
      {commands.map(({ repo, name, timeout }) => <div key={JSON.stringify([repo, name])} className="flex items-center gap-2">
        <div className="mr-auto min-w-0">
          <p>{name}</p>
          <p className="text-xs text-muted-foreground">{repo || "Project folder"} · {timeout % 60 ? `${timeout} seconds` : `${timeout / 60} minutes`}</p>
        </div>
        <Button size="sm" variant="outline" aria-label={`Run ${name} in ${repo || "project folder"}`} onClick={() => change({ repo, name })}>
          {uncertain && "name" in uncertain && uncertain.repo === repo && uncertain.name === name ? "Retry start" : "Run"}
        </Button>
      </div>)}
      <label className="grid gap-1.5">Command
        <Input autoComplete="off" spellCheck={false} placeholder="pnpm test" className="font-mono" value={command} onChange={e => setCommand(e.target.value)} />
      </label>
      <p className="text-xs text-muted-foreground">Jobs keep the machine running at normal rates. Commands and output are saved. Don’t include secrets.</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="flex items-center gap-2">Timeout
          <Input className="w-20 tabular-nums" type="number" min={1} max={360} value={minutes} onChange={e => setMinutes(e.target.value)} /> minutes
        </label>
        <Button size="sm" disabled={!command.trim() || !Number.isInteger(Number(minutes)) || timeout < 60 || timeout > 21600} onClick={() => change({ command, timeout })}>
          {uncertain && "command" in uncertain && uncertain.command === command && uncertain.timeout === timeout ? "Retry start" : "Start job"}
        </Button>
      </div>
    </>}
    {jobs?.length === 0 && <p className="text-xs text-muted-foreground">No jobs yet.</p>}
    {jobs?.map(job => <div key={job.id} className="grid min-w-0 gap-1.5 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{stateLabel[job.state]}</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {new Date(job.started * 1000).toLocaleDateString()} · {clock(job.started)}
          {activeJob(job) ? ` · Timeout at ${clock(job.deadline)}` : job.finished ? ` – ${clock(job.finished)}` : ""}
          {job.exitCode != null && ` · Exit ${job.exitCode}`}
        </span>
        {running && activeJob(job) && <Button variant="destructive" size="xs" className="ml-auto" onClick={() => change({ job: job.id })}>Cancel job</Button>}
      </div>
      <code className="whitespace-pre-wrap">{job.command}</code>
      {job.output && <details className="min-w-0 text-xs">
        <summary className="cursor-pointer text-muted-foreground">Output</summary>
        <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-muted/50 p-3 whitespace-pre-wrap">{job.output}</pre>
      </details>}
    </div>)}
  </fieldset>;
}
