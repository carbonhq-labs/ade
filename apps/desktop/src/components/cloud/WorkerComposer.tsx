import { useEffect, useRef, useState } from "react";
import { ArrowUp, Atom, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { readLocalStorage } from "@/hooks/useLocalStorage";
import { sizeAllowed } from "@/lib/taskOptions";
import { hasHostedDelivery, loadOverview, openCloudTask, request, type Machine, type Overview, type Workspace } from "@/lib/workspaceCloud";
import { PrivateProjectSetup } from "./PrivateProjectSetup";
import { useTaskWorkflow } from "./PrivateWorkflow";

type Pending = { requestId: string; project: string };
type Receipt = { requestId: string; action: "create" | "reply"; state: "queued" | "claimed" | "failed" | "expired" | "succeeded";
  status: number | null; taskId: string | null; workerOnline?: boolean };
const storage = (overview: Overview, workspace: string, id?: string) =>
  `carbon.dispatch.${import.meta.env.VITE_CARBON_CLOUD_URL}.${overview.user.id}.${workspace}.${id ?? "new"}`;

export function NewWorkerTask({ w, overview, setupOnly, atom }: { w: Workspace; overview: Overview; setupOnly?: boolean; atom?: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => openCloudTask.subscribe(() => setOpen(false)), []);
  const pending = readLocalStorage<Pending | null>(storage(overview, w.id, atom ? "new-atom" : undefined), null);
  const title = atom ? "New private Atom" : "New private task";
  const setup = overview.hosted && (setupOnly || !pending) && !w.projects.some(p => !p.archived);
  const available = overview.hosted?.setup && w.owner && w.plan;
  if (setupOnly && !setup) return null;
  return <Dialog open={open} onOpenChange={setOpen}>
    {setupOnly ? <Button onClick={() => setOpen(true)}>Set up private project</Button> :
      <Button variant="ghost" size="sm" className="justify-start rounded-full" onClick={() => setOpen(true)}>
        {atom ? <Atom /> : <Plus />}{pending ? atom ? "Check Atom delivery" : "Check task delivery" : title}
      </Button>}
    <DialogContent className="grid max-h-[90dvh] w-[94vw] gap-4 overflow-y-auto text-ui motion-reduce:animate-none">
      <div className="grid gap-1 pr-6 wrap-anywhere">
        <DialogTitle>{setup ? "Set up private project" : title}</DialogTitle>
        <DialogDescription>{w.name} · {overview.hosted ? overview.user.email ?? overview.user.name : "Sandbox worker. Test agent only, no real charges."}</DialogDescription>
      </div>
      {setup ? available ? open && <PrivateProjectSetup workspace={w.id} overview={overview} /> :
        <p>{w.owner ? "Private project setup is unavailable." : "Ask the workspace owner to set up a private project."}</p>
        : <WorkerComposer workspace={w.id} overview={overview} atom={atom} />}
    </DialogContent>
  </Dialog>;
}

type ComposerProps = {
  overview: Overview; workspace: string; machine?: Machine; disabled?: boolean; working?: boolean; atom?: boolean;
};

export function WorkerComposer(props: ComposerProps) {
  const { overview, workspace, machine } = props;
  if (hasHostedDelivery(overview) && !overview.workspaces.find(w => w.id === workspace)?.owner) {
    return machine?.handoff?.grant && machine.creator !== overview.user.id
      ? <TeamReply {...props} machine={machine} grant={machine.handoff.grant} /> : null;
  }
  return <OwnerComposer {...props} />;
}

function TeamReply({ overview, workspace, machine, disabled, grant }: ComposerProps & { machine: Machine; grant: string }) {
  const [prompt, setPrompt] = useState("");
  const [sent, setSent] = useState(false);
  const size = overview.sizes.find(s => s.id === machine.size);
  const flow = useTaskWorkflow(overview, workspace, machine.id, "reply", () => {
    setPrompt("");
    setSent(true);
  });
  const blocked = machine.state !== "running" ? "Only the owner can resume this machine." :
    !size ? "Waiting for the machine rate." : disabled ? "Waiting for the worker to update this conversation…" : "";
  function send() {
    if (blocked || flow.pending || !prompt.trim()) return;
    setSent(false);
    flow.send("teamReply", { prompt, grant });
  }
  return <div className="grid gap-3">
    {flow.notice}
    {sent && <p role="status" className="text-muted-foreground">Delivered to the worker.</p>}
    {blocked ? <p className="text-muted-foreground">{blocked}</p> : !flow.pending &&
      <form className="grid gap-3" onSubmit={e => { e.preventDefault(); send(); }}>
        <p className="text-xs text-pretty text-muted-foreground">Your replies use the owner’s Anthropic API key and {size?.weight}× workspace minutes. The owner sees every message.</p>
        <div className="grid gap-2 rounded-2xl border border-border bg-card p-3 shadow-sm">
          <WorkerMessage reply prompt={prompt} change={value => { setPrompt(value); setSent(false); }} send={send} />
          <Button size="sm" className="justify-self-end" disabled={!prompt.trim()}>Send<ArrowUp /></Button>
        </div>
      </form>}
  </div>;
}

function WorkerMessage({ reply, prompt, change, send }: {
  reply: boolean; prompt: string; change: (value: string) => void; send: (queue: boolean) => void;
}) {
  return <textarea aria-label={reply ? "Message" : "Task"} rows={3} autoFocus required maxLength={16000} value={prompt}
    placeholder={reply ? "Send a message" : "Describe the task…"} className="min-w-0 resize-none px-1 outline-none"
    onChange={e => change(e.target.value)} onKeyDown={e => {
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
        e.preventDefault();
        send(reply && (e.ctrlKey || e.metaKey));
      }
    }} />;
}

function OwnerComposer({ overview, workspace, machine, disabled, working, atom }: ComposerProps) {
  const key = storage(overview, workspace, atom ? "new-atom" : machine?.id);
  const w = overview.workspaces.find(item => item.id === workspace);
  const projects = w?.projects.filter(p => !p.archived && (!atom || (p.audience === "private" && p.creator === overview.user.id))) ?? [];
  const sizes = overview.sizes.filter(s => w && sizeAllowed(w, s));
  const [pending, setPending] = useState(() => readLocalStorage<Pending | null>(key, null));
  const [selected, setSelected] = useState("");
  const [sizeId, setSize] = useState(sizes[0]?.id ?? "");
  const [prompt, setPrompt] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const sending = useRef(false);
  const project = projects.find(p => p.id === (machine?.project ?? (selected || projects[0]?.id)));
  const size = sizes.find(s => s.id === (machine?.size ?? sizeId));
  const hosted = !!overview.hosted;
  const resume = hosted && machine?.kind === "atom" && machine.state === "stopped";
  const action = machine ? "reply" : "create";

  function clear(item: Pending) {
    if (readLocalStorage<Pending | null>(key, null)?.requestId === item.requestId) localStorage.removeItem(key);
    setPending(null);
    setStatus("");
  }
  useEffect(() => {
    if (!pending || submitting) return;
    let live = true, timer: number;
    const check = async () => {
      try {
        const r = await request<Receipt>("desktop/receipt", { workspace, ...pending });
        if (!live) return;
        if (r.requestId !== pending.requestId || r.action !== action) throw new Error();
        setError("");
        if (r.state === "queued" || r.state === "claimed") {
          setStatus(r.workerOnline === false ? "Worker offline. You can close this view and check delivery later." :
            r.state === "queued" ? "Queued for the private worker…" : hosted ? "Delivering to Claude Code…" : "Delivering to the test agent…");
          timer = window.setTimeout(check, r.workerOnline === false ? 5000 : 1500);
          return;
        }
        if (r.state === "failed" || r.state === "expired") {
          clear(pending);
          setError(r.status === 402 || r.status === 403 ? "Access changed. Check your plan and project." :
            r.status === 429 ? "Worker limit reached. Try again later." :
            "Delivery wasn’t confirmed. Check your tasks before sending again.");
          return;
        }
        if (r.state !== "succeeded" || !r.taskId || (machine && r.taskId !== machine.id)) throw new Error();
        const latest = await loadOverview();
        if (!live) return;
        if (latest.user.id !== overview.user.id || !latest.workspaces.find(w => w.id === workspace)?.machines.some(m => m.id === r.taskId)) throw new Error();
        clear(pending);
        setPrompt("");
        if (!machine) openCloudTask.emit(r.taskId);
        else setStatus("Delivered to the worker.");
      } catch {
        if (!live) return;
        setStatus("");
        setError("Can’t confirm delivery. Check the receipt before sending again.");
      }
    };
    void check();
    return () => { live = false; clearTimeout(timer); };
  }, [pending, checking, submitting, action, key, workspace, machine?.id, overview.user.id, hosted]);

  async function send(queue: boolean) {
    if (pending || sending.current || disabled || !project || !size || !prompt.trim()) return;
    const existing = readLocalStorage<Pending | null>(key, null);
    if (existing) return setPending(existing);
    const item = { project: project.id, requestId: crypto.randomUUID() };
    sending.current = true;
    setError("");
    setStatus("Submitting…");
    try {
      localStorage.setItem(key, JSON.stringify(item));
    } catch {
      sending.current = false;
      setStatus("");
      setError("Allow local storage to save a delivery receipt before sending.");
      return;
    }
    setSubmitting(true);
    setPending(item);
    try {
      await request(`desktop/${action}`, { ...item, workspace, id: machine?.id, prompt, size: size.id, ...(atom && { kind: "atom" }),
        delivery: machine && (working || queue) ? queue ? "queue" : "steer" : undefined,
        consent: { model: overview.versions.anthropic, github: overview.versions.github ?? null, weight: size.weight,
          setup: project.setupVersion ?? 0, copy: project.copyVersion ?? null, branch: project.branch ?? "" } });
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status && status >= 400 && status < 500) {
        clear(item);
        setError((e as Error).message);
      }
    } finally { sending.current = false; setSubmitting(false); }
  }

  const plan = hosted && overview.plans.find(p => p.id === w?.plan);
  const blocked = machine && machine.state !== "running" && !resume ? `Machine ${machine.state}.` :
    !project || !overview.versions.anthropic || (hosted && !overview.versions.github) ? hosted
      ? "Check your private project and connections in My account." : "Waiting for a sandbox project and test connection." :
    hosted && (!plan || !sizes.length || (machine && !size)) ? "No machine is available for this plan." :
    disabled ? "Waiting for the worker to update this conversation…" : "";
  return <div className="grid gap-3">
    {status && <p role="status" className="text-muted-foreground">{status}</p>}
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {pending ? error && <div className="flex gap-2">
      <Button size="sm" onClick={() => setChecking(value => !value)}>Check receipt</Button>
      <Button size="sm" variant="ghost" onClick={() => clear(pending)}>Dismiss receipt</Button>
    </div> : blocked ? <p className="text-muted-foreground">{blocked}</p> :
      <form className="grid gap-3" onSubmit={event => { event.preventDefault(); void send(false); }}>
        {!machine && <div className="flex flex-wrap items-center gap-2">
          <SelectField label="Project" value={project?.id ?? ""} onChange={setSelected}
            options={projects.map(p => ({ value: p.id, label: p.name || p.repo || p.id }))} />
          <SelectField label="Machine size" value={size?.id ?? null} placeholder="Choose a size" onChange={setSize}
            options={sizes.map(s => ({ value: s.id, label: `${s.cpu} CPU / ${s.ram} GB · ${s.weight}×` }))} />
        </div>}
        {plan && size && <p className="text-xs text-pretty wrap-anywhere text-muted-foreground">
          Private Boat machine · Each minute uses {size.weight} {size.weight === 1 ? "minute" : "minutes"} from {w?.name}’s {plan.name} allowance.
          {" "}Anthropic bills model usage separately to the account behind your API key.
        </p>}
        {atom && <p>Give your Atom a name. Send its first message after creation, then return to the same conversation later.</p>}
        {resume && <p>Sending a message restarts this Atom and uses workspace minutes.</p>}
        <div className="grid gap-2 rounded-2xl border border-border bg-card p-3 shadow-sm">
          {atom ? <Input aria-label="Atom name" placeholder="Atom name" autoFocus required maxLength={80} value={prompt} onChange={e => setPrompt(e.target.value)} /> :
            <WorkerMessage reply={!!machine} prompt={prompt} change={value => { setPrompt(value); setStatus(""); }} send={send} />}
          <div className="flex items-center justify-end gap-2">
            {working && <Button type="button" variant="outline" size="sm" disabled={!prompt.trim()} onClick={() => void send(true)}>Queue</Button>}
            <Button size="sm" disabled={!size || !prompt.trim()}>{atom ? "Create private Atom" : !machine ? "Start task" : resume ? "Resume and send" : working ? "Steer" : "Send"}<ArrowUp /></Button>
          </div>
        </div>
      </form>}
  </div>;
}
