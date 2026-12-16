import { useState } from "react";
import { Monitor, Users } from "lucide-react";
import { Dialog as Primitive } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { sizeAllowed } from "@/lib/taskOptions";
import { loadOverview, request, type Machine, type Overview, type Workspace } from "@/lib/workspaceCloud";
import { MachinePreviews } from "./MachinePreviews";
import { useTaskWorkflow } from "./PrivateWorkflow";
import { TaskDelivery } from "./TaskDelivery";

type Props = { w: Workspace; overview: Overview; m: Machine };
type Size = Overview["sizes"][number];
const dialog = "max-h-[90dvh] w-[94vw] max-w-lg grid-cols-1 overflow-y-auto bg-background text-ui wrap-anywhere motion-reduce:animate-none";

export function HostedTaskControls({ w, m, overview }: Props) {
  const owner = w.owner && m.creator === overview.user.id;
  const running = m.state === "running";
  const size = overview.sizes.find(s => s.id === m.size);
  const project = w.projects.find(p => p.id === m.project);
  const publish = owner && !m.handoff && overview.publishing === true && m.publishable === true;
  return <>
    {!owner && <span className="text-xs text-muted-foreground">Shared with you</span>}
    {publish && project?.repo && <TaskDelivery workspace={w.id} id={m.id} repo={project.repo} running={running} hosted={overview} weight={size?.weight} />}
    {overview.portPreviews === true && <Dialog key={m.handoff?.grant}>
      <Primitive.Trigger asChild><Button variant="outline" size="sm"><Monitor />Previews</Button></Primitive.Trigger>
      <DialogContent className={dialog}>
        <header className="grid gap-1 pe-7">
          <DialogTitle>{owner ? "Private previews" : "Shared previews"}</DialogTitle>
          <DialogDescription>{m.name}</DialogDescription>
        </header>
        <MachinePreviews workspace={w.id} id={m.id} owner={owner} running={running}
          ports inspect={false} hosted={overview} handoff={m.handoff} />
      </DialogContent>
    </Dialog>}
    {owner && <>
      <TaskAccess w={w} m={m} overview={overview} size={size} />
      <TaskPower w={w} m={m} overview={overview} size={size} />
    </>}
  </>;
}

function TaskAccess({ w, m, overview, size }: Props & { size?: Size }) {
  const [email, setEmail] = useState("");
  const [consent, setConsent] = useState("");
  const [revoking, setRevoking] = useState(false);
  const [error, setError] = useState("");
  const flow = useTaskWorkflow(overview, w.id, m.id, "share", () => { setEmail(""); setConsent(""); });
  const accessRevision = m.accessRevision ?? 0;
  const terms = JSON.stringify([email.trim(), size?.id, size?.weight, accessRevision]);
  async function revoke() {
    if (revoking || !m.handoff) return;
    setRevoking(true);
    setError("");
    try {
      await request("team/revoke", { workspace: w.id, id: m.id, grant: m.handoff.grant });
      await loadOverview();
    } catch {
      setError("Couldn’t confirm revocation. Refresh to check who still has access.");
    } finally { setRevoking(false); }
  }
  return <Dialog onOpenChange={() => { setEmail(""); setConsent(""); setError(""); }}>
    <Primitive.Trigger asChild>
      <Button variant="outline" size="sm"><Users />{m.handoff ? "Manage access" : "Share task"}</Button>
    </Primitive.Trigger>
    <DialogContent className={dialog}>
      <header className="grid gap-1 pe-7">
        <DialogTitle>{m.handoff ? "Task access" : "Share with one teammate"}</DialogTitle>
        <DialogDescription>{m.name} · {w.name}</DialogDescription>
      </header>
      {m.handoff ? <>
        <p><strong>{m.handoff.email}</strong> can read and reply to this task. After revoking access, review the changes before resuming publishing manually.</p>
        <Button className="justify-self-end" variant="destructive" disabled={revoking} onClick={revoke}>
          {revoking ? "Revoking…" : "Revoke access"}
        </Button>
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </> : !size ? <p>Check the machine rate before sharing.</p> :
        <form className="grid gap-3" onSubmit={e => {
          e.preventDefault();
          if (email.trim() && consent === terms) flow.send("teamGrant", {
            email: email.trim(), confirm: true, size: size.id, weight: size.weight, accessRevision,
          });
        }}>
          <label className="grid gap-1.5">Teammate’s verified Carbon email
            <Input type="email" name="email" autoComplete="off" required value={email} disabled={flow.pending}
              onChange={e => { setEmail(e.target.value); setConsent(""); }} />
          </label>
          <p>Only share with someone you trust. They can read the entire task and use the agent to change code and access the machine’s environment, including secrets. Publishing pauses and stays on hold after you revoke access.</p>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" required disabled={flow.pending || !email.trim()} checked={consent === terms}
              onChange={e => setConsent(e.target.checked ? terms : "")} />
            <span>I trust this teammate with the task and environment. Their replies use my Anthropic API key and {size.weight}× workspace minutes.</span>
          </label>
          <Button className="justify-self-end" disabled={flow.pending || !email.trim() || consent !== terms}>Grant access</Button>
        </form>}
      {flow.notice}
    </DialogContent>
  </Dialog>;
}

function TaskPower({ w, m, overview, size }: Props & { size?: Size }) {
  const [open, setOpen] = useState(false);
  const flow = useTaskWorkflow(overview, w.id, m.id, "power", () => setOpen(false));
  if (m.state === "running") return <>
    <Button size="sm" variant="outline" disabled={flow.pending} onClick={() => flow.send("taskStop")}>Stop machine</Button>
    {flow.notice}
  </>;
  if (m.state !== "stopped") return flow.notice;
  return <Dialog open={open} onOpenChange={setOpen}>
    <Primitive.Trigger asChild><Button size="sm">Resume machine</Button></Primitive.Trigger>
    <DialogContent className={dialog}>
      <header className="grid gap-1 pe-7">
        <DialogTitle>Resume machine?</DialogTitle>
        <DialogDescription>{m.name} · {w.name}</DialogDescription>
      </header>
      {size && sizeAllowed(w, size) ? <>
        <p>This machine uses {size.weight}× workspace minutes. Anthropic bills your API key separately.</p>
        {m.handoff && <p>{m.handoff.email} still has access and can reply when the machine resumes.</p>}
        <Button className="justify-self-end" disabled={flow.pending} onClick={() =>
          flow.send("taskResume", { confirm: true, size: size.id, weight: size.weight })}>Confirm resume</Button>
      </> : <p>This machine size is unavailable.</p>}
      {flow.notice}
    </DialogContent>
  </Dialog>;
}
