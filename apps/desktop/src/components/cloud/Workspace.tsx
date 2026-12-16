import { WorkspaceProjects } from "./WorkspaceProjects";
import { SharedTranscript } from "./SharedTranscript";
import { MachineControls, clock, machineActivity } from "./MachineControls";
import { MachineSetupLaunch, type LaunchSetup } from "./MachineSetupLaunch";
import { uniqueProject, useSetupReview } from "./SetupReview";
import { ChatControls, RecoveredPrompts, usePresence, type Control } from "./ChatControls";
import { CloudCrew } from "./CloudCrew";
import { CloudArtifacts } from "./CloudArtifacts";
import { CloudActivity } from "./CloudActivity";
import { organization, organize, sizeAllowed } from "@/lib/taskOptions";
import { ProjectEnvironment, type Panel } from "./ProjectEnvironment";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUp, Atom, Cloud, Plus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { canPublish, hasModelConnection, openCloudTask, external, request, type Chat, type Launch, type Machine, type Overview, type Resource, type Workspace as Team } from "@/lib/workspaceCloud";
import { WorkerComposer } from "./WorkerComposer";
import { providers } from "./Connections";
import { cloudProviders, type CloudProvider } from "@/lib/cloudAccounts";
import type { Run } from "./WorkspaceDialog";

type Props = {
  section?: View;
  w: Team; overview: Overview; plan: Overview["plans"][number]; launch: Launch;
  run: Run; connect: () => void; refresh: () => Promise<void>;
};
type View = "Machines" | "Projects" | "Members" | "Billing";
type Call = (action: string, data?: object) => Promise<{ id: string; url: string; code: string }>;
const row = "flex flex-wrap items-center gap-2 border-b border-border py-3 last:border-0";
const label = { workspace: "Everyone", private: "Only me", specific: "Specific people" };

export const visibilityOptions = [
  { value: "private", label: "Only me" },
  { value: "workspace", label: "Everyone in the workspace" },
] as const;

function initialSharing(w: Team) {
  return w.mySharing === "workspace" || (w.mySharing === "inherit" && w.defaultSharing === "workspace") ? "workspace" : "private";
}

export default function Workspace({ w, overview, plan, launch, run, refresh, connect, section }: Props) {
  const [view, setView] = useState<View>(section ?? (launch.projects || launch.repo && !w.projects.some(p => p.repo === launch.repo) ? "Projects" : "Machines"));
  const [creating, setCreating] = useState(launch.kind);
  const connected = hasModelConnection(overview);
  const [invite, setInvite] = useState<{ email: string; code: string }[]>([]);
  const [emails, setEmails] = useState("");
  const [role, setRole] = useState("");
  const [memberSearch, setMemberSearch] = useState("");
  const admin = w.owner || w.admin;
  const [selected, setSelected] = useState(launch.machine ?? "");
  const [editing, setEditing] = useState("");
  const [confirm, setConfirm] = useState("");
  useEffect(() => { setInvite([]); }, [w.members.length]);
  const user = overview.user.id;
  const call: Call = (action, data) => request(action, { workspace: w.id, ...data });
  const machine = w.machines.find(m => m.id === selected);
  const [query, setQuery] = useState("");
  const [environment, setEnvironment] = useState<{ id: string; panel: Panel }>();
  const configure = w.projects.find(p => p.id === environment?.id);
  const localTasks = w.transcripts ?? [];
  const transcript = localTasks.find(t => t.id === selected);
  const [info, setInfo] = useState(organization);
  const labels = (item: Resource) => {
    const data = info[item.id] ?? item.labels;
    return data ? [...data.folders, ...data.tags.map(t => "#" + t)].join(" · ") : "";
  };
  const matches = (item: Resource & { name: string }) => (item.name + " " + labels(item)).toLowerCase().includes(query.trim().toLowerCase());
  const sharing = [...w.projects, ...w.machines, ...localTasks].find(item => item.id === editing && item.creator === user);
  const available = Math.max(0, plan.minutes - Math.ceil(w.reserved / 60));
  function act(action: string, data: object) {
    run(async () => { await call(action, data); setConfirm(""); await refresh(); });
  }
  function share(item: Resource) {
    return item.creator === user ? <Button size="xs" variant="outline" onClick={() => setEditing(item.id)}>
      <Users />{label[item.audience]}</Button> : <span className="text-muted-foreground">Shared with you</span>;
  }
  if (sharing) return <Access key={sharing.id} w={w} item={sharing} close={() => setEditing("")}
    save={(audience, users) => run(async () => {
      await call("share", { id: sharing.id, audience: audience === "specific" && !users.length ? "private" : audience, users }); setEditing(""); await refresh();
    })} />;
  if (transcript) return <SharedTranscript key={transcript.id} item={transcript} workspace={w.id} close={() => setSelected("")} access={share(transcript)} />;
  if (machine && machine.state === "running") return <Conversation key={machine.id} m={machine} workspace={w.id} overview={overview}
    close={() => setSelected("")} access={share(machine)} />;
  return <>
    {!section && <nav className="flex flex-wrap gap-1 border-b border-border pb-2" aria-label="Workspace sections">
      {(["Machines", "Projects", "Members", "Billing"] as const).map(v =>
        <Button key={v} size="sm" variant={v === view ? "secondary" : "ghost"} aria-pressed={view === v}
          onClick={() => { setConfirm(""); setView(v); }}>{v}</Button>)}
      <div className="ml-auto flex items-center gap-2">
        <CloudActivity w={w} overview={overview} />
        <CloudArtifacts w={w} overview={overview} />
      </div>
    </nav>}
    <div className="min-h-48 py-3">
      {view === "Machines" && !creating && <>
        {section && (overview.artifacts || overview.taskActivity) && <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="mr-auto font-medium">Workspace</span>
          <CloudActivity w={w} overview={overview} />
          <CloudArtifacts w={w} overview={overview} />
        </div>}
        {machine ? <Button size="xs" variant="ghost" onClick={() => setSelected("")}>Back to machines</Button> :
          !!(localTasks.length + w.machines.length) && <Input className="mb-4" aria-label="Search tasks" placeholder="Search tasks, folders and tags" value={query} onChange={e => setQuery(e.target.value)} />}
        {!machine && !!localTasks.length && <h2 className="font-medium">Shared local tasks</h2>}
        {!machine && localTasks.filter(matches).map(t => <div key={t.id} className={row}>
          <div className="mr-auto min-w-0 flex-1"><p className="truncate">{t.name}</p>
            <span className="text-xs text-muted-foreground">Read-only {labels(t)}</span></div>
          {share(t)}
          <Button size="xs" variant="outline" onClick={() => setSelected(t.id)}>Open</Button>
          {t.creator === user && <Button size="xs" variant="ghost" onClick={() => confirm === t.id ?
            act("transcriptDelete", { id: t.id }) : setConfirm(t.id)}>{confirm === t.id ? "Confirm stop sharing" : "Stop sharing"}</Button>}
        </div>)}
      </>}
      {view === "Machines" && (overview.compute === false ? <p className="py-5 text-muted-foreground">Cloud machines are disabled in this preview.</p> : creating && connected ?
        <Create w={w} overview={overview} launch={launch} kind={creating} close={() => setCreating(undefined)}
          submit={data => run(async () => {
            const result = await call("create", data);
            setCreating(undefined); await refresh();
            if (creating === "task") openCloudTask.emit(result.id); else setSelected(result.id);
          })} /> :
        <>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-auto font-medium">Cloud machines</h2>
            {connected ? <>
              <Button size="sm" variant="outline" onClick={() => setCreating("task")}><Plus />New task</Button>
              <Button size="sm" onClick={() => setCreating("atom")}><Atom />New Cloud Atom</Button>
            </> : <Button size="sm" variant="outline" onClick={connect}>Connect a model in Accounts</Button>}
          </div>
          {connected && !w.machines.length && <p className="mx-auto max-w-xs py-10 text-center text-muted-foreground">Start a task or create a Cloud Atom.</p>}
          {(machine ? [machine] : w.machines.filter(matches)).sort((a, b) => Number(!!info[b.id]?.pinned) - Number(!!info[a.id]?.pinned)).map(m => <div key={m.id} className={row}>
            {m.kind === "atom" ? <Atom className="size-4" /> : <Cloud className="size-4" />}
            <div className="mr-auto min-w-0 flex-[1_1_12rem]">
              <p className="truncate font-medium">{info[m.id]?.pinned && "Pinned · "}{m.name}</p>
              {labels(m) && <p className="truncate text-xs text-muted-foreground">{labels(m)}</p>}
              <p className="truncate text-xs text-muted-foreground">{m.state} · {cloudProviders[m.harness as CloudProvider]?.name} · {m.size}
                {m.project && " · " + (w.projects.find(p => p.id === m.project)?.name || w.projects.find(p => p.id === m.project)?.repo)}
                {m.deadline && ` · ${overview.lifecycle ? "reserved until" : "stops"} ${clock(m.deadline)}`}</p>
              {overview.lifecycle && machineActivity(m) && <p className="text-xs wrap-anywhere text-muted-foreground">{machineActivity(m)}</p>}
            </div>
            <div className="ml-auto flex flex-wrap items-center gap-2">
            {confirm === m.id ? <>
              <Button size="xs" variant="ghost" onClick={() => setConfirm("")}>Cancel</Button>
              <Button size="xs" variant="destructive" onClick={() => act("delete", { id: m.id })}>Delete permanently</Button>
            </> : <>
              {m.kind === "task" && <Button size="xs" variant="ghost" onClick={() => {
                organize(m.id, { ...info[m.id] ?? m.labels, pinned: !info[m.id]?.pinned });
                setInfo(organization());
              }}>{info[m.id]?.pinned ? "Unpin" : "Pin"}</Button>}
              {share(m)}
              {m.state === "running" && <>
                <Button size="xs" variant="outline" onClick={() => m.kind === "task" ? openCloudTask.emit(m.id) : setSelected(m.id)}>Open</Button>
                <Button size="xs" variant="ghost" onClick={() => act("stop", { id: m.id })}>Stop</Button>
              </>}
              {m.state === "stopped" && <>
                <CloudActivity w={w} overview={overview} m={m} />
                <CloudArtifacts w={w} overview={overview} m={m} />
                <CloudCrew workspace={w.id} m={m} overview={overview} />
                <MachineControls workspace={w.id} m={m} overview={overview} />
                {m.needsKey ? <span className="text-muted-foreground">{m.creator === user ?
                  <Button type="button" size="xs" variant="outline" onClick={connect}>Connect {providers[m.modelProvider].label}</Button> : "Waiting for the owner to connect"}</span> :
                  <Button size="xs" variant="outline" onClick={() => act("resume", { id: m.id })}>Resume</Button>}
                {m.creator === user && <Button size="xs" variant="ghost" onClick={() => setConfirm(m.id)}>Delete</Button>}
              </>}
            </>}
            </div>
          </div>)}
        </>)}
      {view === "Projects" && <WorkspaceProjects w={w} overview={overview} launch={launch} share={share} configure={setEnvironment} refresh={refresh} run={run} />}
      {environment && configure && <ProjectEnvironment panel={environment.panel} project={configure} workspace={w.id} overview={overview} w={w}
        close={() => setEnvironment(undefined)} owner={configure.creator === user} simulated={overview.local} />}
      {view === "Members" && <>
        {admin && <div data-setting="Invitations" className="grid gap-2">
          <div className="flex items-center gap-2">
            <Input placeholder="Restrict to emails (optional)" aria-label="Invitation emails" value={emails} onChange={e => setEmails(e.target.value)} />
            <Button size="sm" onClick={() => run(async () => {
              const result = await request<{ codes?: typeof invite; code: string }>("invite", { workspace: w.id, emails: emails.trim() });
              setInvite(result.codes ?? [{ email: "", code: result.code }]);
              setEmails("");
              await refresh();
            })}>{emails.trim() ? "Create invite codes" : "Create invite code"}</Button>
          </div>
          <p className="text-xs text-muted-foreground">Separate emails with commas. Send each code privately. It works once and expires in 24 hours.</p>
          {invite.map(({ email, code }) => <label key={code} className="grid gap-1">{email}
            <Input readOnly value={code} aria-label="Invite code" onFocus={e => e.target.select()} /></label>)}
        </div>}
        {admin && w.invites?.map(item => <div key={item.id} className={row}>
          <span className="mr-auto text-muted-foreground">{item.email || "Invite"} expires {new Date(item.expires * 1000).toLocaleString()}</span>
          <Button size="xs" variant="outline" onClick={() => run(async () => {
            await call("revoke", { id: item.id }); setInvite([]); await refresh();
          })}>Revoke</Button>
        </div>)}
        <div className="my-3 flex gap-2">
          <Input type="search" aria-label="Search members" placeholder="Search members" value={memberSearch} onChange={e => setMemberSearch(e.target.value)} />
          <SelectField label="Filter roles" roundedMenu value={role} onChange={setRole} options={["", "owner", "admin", "member"].map(value => ({ value, label: value ? value[0].toUpperCase() + value.slice(1) : "All roles" }))} />
        </div>
        {w.members.filter(p => (!role || role === (p.owner ? "owner" : p.role || "member")) && (p.name + " " + p.email).toLowerCase().includes(memberSearch.trim().toLowerCase())).map(p => <div key={p.id} className={row}>
          <div className="mr-auto min-w-0"><p className="truncate">{p.name}{p.id === user && " (you)"}</p>
            <p className="truncate text-xs text-muted-foreground">{p.email}{p.joined && " · Joined " + new Date(p.joined * 1000).toLocaleDateString()}</p></div>
          {w.owner && !p.owner ? <SelectField label={"Role for " + p.name} size="sm" roundedMenu value={p.role ?? "member"}
            options={[{ value: "member", label: "Member" }, { value: "admin", label: "Admin" }]}
            onChange={role => act("role", { member: p.id, role })} /> :
            <span className="capitalize text-muted-foreground">{p.owner ? "Owner" : p.role || "member"}</span>}
          {admin && !p.owner && (w.owner || p.role !== "admin") && p.id !== user && (confirm === p.id ?
            <><Button size="xs" variant="ghost" onClick={() => setConfirm("")}>Cancel</Button>
              <Button size="xs" variant="destructive" onClick={() => act("remove", { member: p.id })}>Confirm removal</Button></> :
            <Button size="xs" variant="outline" onClick={() => setConfirm(p.id)}>Remove</Button>)}
        </div>)}
      </>}
      {view === "Billing" && <div data-setting="Plan" className="grid gap-3">
        <h2 className="font-medium">{plan.name} · ${plan.dollars}/month</h2>
        <p>{plan.minutes.toLocaleString("en-US")} shared machine minutes for unlimited members. No per-seat fee.</p>
        <p className="text-muted-foreground">{Math.ceil(w.used / 60)} minutes used. {Math.ceil((w.reserved - w.used) / 60)} reserved for active machines.
          {w.expires && " Period ends " + new Date(w.expires * 1000).toLocaleDateString() + "."}</p>
        {w.owner && <Button className="justify-self-start" variant="outline" onClick={() => run(async () => {
          await external((await call("portal")).url);
        })}>Manage subscription</Button>}
      </div>}
    </div>
    {!section && <footer className="flex justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
      <span>{plan.name}</span><span className="tabular-nums">{available.toLocaleString("en-US")} machine minutes available</span>
    </footer>}
  </>;
}

function Create({ w, overview, launch, kind, close, submit }: Pick<Props, "w" | "overview" | "launch"> & {
  kind: string; close: () => void; submit: (data: object) => void;
}) {
  const [project, setProject] = useState(() => uniqueProject(w.projects, launch.repo)?.id ?? "");
  const [size, setSize] = useState(w.projects.find(p => p.id === project)?.size ?? overview.sizes.find(s => sizeAllowed(w, s))?.id ?? "");
  const atom = kind === "atom";
  const [audience, setAudience] = useState(() => !atom && canPublish(overview) ? "private" : initialSharing(w));
  const selectedProject = w.projects.find(p => p.id === project && !p.archived);
  const checkout = !atom && audience === "private" && canPublish(overview) && selectedProject?.repo && selectedProject;
  const withSetup = overview.projectSetup ? selectedProject : undefined;
  const review = useSetupReview(w, withSetup, overview.user.id);
  const blocked = !!project && (!selectedProject || (overview.projectSetup && review.expectedSetup === undefined));
  const choices = Object.entries(overview.agents).flatMap(([harness, ids]) => ids.filter(id => overview.connections.includes(id)).map(modelProvider => ({
    harness, modelProvider, value: harness + "/" + modelProvider,
    label: cloudProviders[harness as CloudProvider].name + (ids.length > 1 ? " · " + providers[modelProvider].label : ""),
  })));
  const [agent, setAgent] = useState(choices[0].value);
  const selected = choices.find(c => c.value === agent);
  const setup = useRef<LaunchSetup>(null);
  return <form className="grid gap-3" onSubmit={e => {
    e.preventDefault();
    if (!selected || blocked || (withSetup && !setup.current)) return;
    const extras = setup.current?.();
    if (extras !== null) submit({ kind, size, project, harness: selected.harness, modelProvider: selected.modelProvider, audience,
      ...Object.fromEntries(new FormData(e.currentTarget)), ...extras });
  }}>
    <h2 className="font-medium">{atom ? "New Cloud Atom" : "New Cloud task"}</h2>
    <Input name="name" autoFocus required maxLength={atom ? 80 : 16000} defaultValue={atom ? launch.name : ""}
      aria-label={atom ? "Atom name" : "Task"} placeholder={atom ? "Name your Atom" : "What should the agent do?"} />
    <div className="grid gap-2 sm:grid-cols-2">
      <SelectField label="Project" value={project} onChange={id => { setProject(id); setSize(w.projects.find(p => p.id === id)?.size ?? overview.sizes.find(s => sizeAllowed(w, s))?.id ?? ""); }}
        options={[{ value: "", label: "No project" }, ...w.projects.filter(p => !p.archived).map(p => ({ value: p.id, label: p.name || p.repo }))]} />
      <SelectField label="Machine size" value={size} onChange={setSize}
        options={overview.sizes.filter(s => sizeAllowed(w, s)).map(s => ({ value: s.id, label: `${s.cpu} CPU / ${s.ram} GB · ${s.weight}× minutes` }))} />
    </div>
    {checkout && <label className="grid gap-1 wrap-anywhere">Base branch for {checkout.repo}
      <Input key={checkout.id} name="branch" placeholder="Repository default" maxLength={240} defaultValue={checkout.branch} />
    </label>}
    <SelectField label={atom ? "Atom access" : "Task access"} roundedMenu value={audience} onChange={setAudience} options={visibilityOptions} />
    {atom && audience === "workspace" && <p>Workspace members with project access can direct this Atom and use your model budget.</p>}
    {!overview.local && <SelectField label="Agent" value={agent} options={choices} onChange={setAgent} />}
    {withSetup && <MachineSetupLaunch key={`${overview.user.id}:${w.id}:${project}:${withSetup.setupVersion}`} ref={setup} w={w} setup={review} atom={atom}
      weight={overview.sizes.find(s => s.id === size)?.weight} simulated={overview.local || overview.demo} />}
    {!selected && <p role="alert">This connection is no longer available. Choose another agent.</p>}
    <p className="text-xs text-muted-foreground">{withSetup ? (!atom && audience !== "private" && !overview.local && !overview.demo &&
      "Everyone with access can use your model budget.") : overview.local ? "Local test agent. No provider charges." :
      "Your agent uses your connection through Carbon’s proxy. Everyone you give access can use your model budget."} {overview.lifecycle ?
        "Machines stop when idle or when the allowance runs out." : "Machines stop after 30 minutes or when the allowance runs out."}</p>
    <div className="flex justify-end gap-2">
      <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
      <Button disabled={!selected || blocked}>{atom ? (audience === "workspace" ? "Create shared Atom" : "Create private Atom") : "Start task"}</Button>
    </div>
  </form>;
}

export function Access({ w, item, close, save }: { w: Team; item: Resource; close: () => void; save: (audience: string, users: string[]) => void }) {
  const [audience, setAudience] = useState(item.audience);
  const [users, setUsers] = useState(item.users);
  return <div className="grid gap-4">
    <h2 className="font-medium">Who has access?</h2>
    <SelectField label="Access" roundedMenu value={audience} onChange={setAudience}
      options={([ "private", "specific", "workspace" ] as const).map(value => ({ value, label: label[value] }))} />
    {audience === "specific" && <div className="grid gap-2">
      {w.members.length === 1 && <p>Invite a teammate in Members first.</p>}
      {w.members.filter(p => p.id !== item.creator).map(p => <label key={p.id} className="flex items-center gap-2">
        <input type="checkbox" checked={users.includes(p.id)} onChange={e => setUsers(e.target.checked ? [...users, p.id] : users.filter(id => id !== p.id))} />
        {p.name} <span className="text-muted-foreground">{p.email}</span>
      </label>)}
    </div>}
    <p className="text-xs text-muted-foreground">{"updated" in item && !("repo" in item) ? "Members can read messages, tool inputs and outputs. Stop sharing to delete the synced copy." : "Cloud tasks and Atoms require project access. Members can direct them using the creator’s model connection and variables."}</p>
    <div className="flex justify-end gap-2">
      <Button variant="ghost" onClick={close}>Cancel</Button>
      <Button onClick={() => save(audience, users)}>Save access</Button>
    </div>
  </div>;
}

export function Conversation({ m, workspace, overview, close, access, full }: {
  full?: boolean; m: Machine; workspace: string; overview: Overview; close: () => void; access: React.ReactNode;
}) {
  const [chat, setChat] = useState<Chat>();
  const [task, setTask] = useState("");
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [recovery, setRecovery] = useState(0);
  const [busy, setBusy] = useState(false);
  const [prompt, setPrompt] = useState("");
  const composer = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const id = m.id;
  const isolated = overview.privateTasks;
  const atom = isolated && overview.hosted && m.kind === "atom";
  const resume = atom && m.state === "stopped";
  const liveControls = !!overview.lifecycle && overview.compute !== false && m.state === "running";
  const owner = m.creator === overview.user.id;
  const working = liveControls && chat?.working;
  const team = (overview.artifacts || overview.taskActivity) && overview.workspaces.find(w => w.id === workspace);
  const activity = liveControls && machineActivity(m, !working);
  usePresence(log, workspace, id, liveControls);
  useEffect(() => {
    if (busy) return;
    let live = true;
    let timer: number;
    async function read() {
      if (document.hidden || log.current?.closest("[hidden], .hidden")) {
        timer = window.setTimeout(read, 2000);
        return;
      }
      try {
        const data = isolated ? await request<Chat>("desktop/read", { workspace, id, project: m.project })
          : await request<Chat>("read", { workspace, id, task: task || null });
        if (live) { setChat(data); setError(""); }
      } catch (e) {
        if (live) { setChat(undefined); setError(e instanceof Error ? e.message : "Couldn’t load the conversation."); }
      }
      if (live) timer = window.setTimeout(read, 2000);
    }
    if (chat) timer = window.setTimeout(read, 2000);
    else void read();
    return () => { live = false; clearTimeout(timer); };
  }, [workspace, id, task, busy, isolated, m.project]);
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [chat?.messages.length]);
  async function update(data: Control | { prompt: string; delivery?: "steer" | "queue" }) {
    if (!chat || busy || error) return false;
    setBusy(true);
    setActionError("");
    try {
      const updated = await request<Chat>("prompt" in data ? "send" : "control", { workspace, id, task: task || null, ...data });
      setChat(updated);
      if ("prompt" in data) setPrompt("");
      return true;
    } catch (e) {
      if ("prompt" in data) setRecovery(n => n + 1);
      setActionError(e instanceof Error ? e.message : "Couldn’t update the conversation.");
      return false;
    } finally { setBusy(false); }
  }
  function send(queue: boolean) {
    if (prompt.trim()) void update({ prompt, ...working && { delivery: queue ? "queue" : "steer" } });
  }
  return <fieldset disabled={busy} className={full ? "flex min-h-0 min-w-0 flex-1 flex-col gap-3" : "grid min-w-0 grid-cols-1 gap-3"}>
    <div className="flex flex-wrap items-center gap-2"><Button variant="ghost" size="icon-sm" aria-label={full ? "Back to tasks" : "Back to machines"} onClick={close}><ArrowLeft /></Button>
      <div className="min-w-0 flex-[1_1_10rem]">
        <h2 className="truncate font-medium">{m.name}</h2>
        {activity && <p className="text-xs text-muted-foreground">{activity}</p>}
      </div>
      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        {!task && team && <CloudActivity w={team} overview={overview} m={m} />}
        {!task && team && <CloudArtifacts w={team} overview={overview} m={m} />}
        {!isolated && !task && <CloudCrew workspace={workspace} m={m} overview={overview} />}
        {!isolated && <MachineControls workspace={workspace} m={m} overview={overview} />}{access}
      </div>
    </div>
    {!!chat?.tasks.length && <SelectField label="Conversation" value={task} onChange={value => {
      setChat(undefined); setTask(value); setPrompt(""); setActionError("");
    }}
      options={[{ value: "", label: "Atom" }, ...chat.tasks.map(t => ({ value: t.id, label: t.title }))]} />}
    <div role="log" ref={log} className={"flex flex-col gap-3 overflow-y-auto select-text " + (full ? "min-h-0 flex-1 py-4" : "h-[36dvh] rounded-xl bg-muted/50 p-3")}>
      {error || !chat ? <p>{error || "Loading…"}</p> : !chat.messages.length ?
        <p className="text-muted-foreground">{atom ? "Send a message to start working in this Atom." : isolated && m.state !== "running" ? "No saved messages." : "Waiting for a reply…"}</p> : chat.messages.map((msg, i) =>
        msg.role === "tool" || msg.role === "output" ? <details key={i} className="rounded-xl border border-border px-3 py-2 text-xs">
          <summary className="cursor-pointer truncate text-muted-foreground">{msg.role === "tool" ? msg.text.split(" ")[0] : "Tool output"}</summary>
          <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap wrap-anywhere">{msg.text}</pre>
        </details> : <p key={i} className={`max-w-[90%] whitespace-pre-wrap wrap-anywhere ${msg.role === "user" ? "self-end rounded-xl bg-card px-3 py-2" : ""}`}>{msg.text}</p>)}
      {chat?.working && !chat.stale && !liveControls && !!chat.messages.length && <span role="status" className="text-xs text-muted-foreground">Working…</span>}
    </div>
    {liveControls && <div className="grid max-h-[38dvh] shrink-0 grid-cols-1 gap-2 overflow-y-auto empty:hidden">
      {chat && <ChatControls chat={chat} control={update} owner={owner} scope={`${overview.user.id}:${workspace}:${id}:${task}`} />}
      {owner && <RecoveredPrompts key={`${task}:${recovery}`} workspace={workspace} id={id} task={task} copy={prompt ? undefined : text => {
        setPrompt(text);
        composer.current?.focus();
      }} />}
    </div>}
    {actionError && <p role="alert" className="text-destructive">{actionError}</p>}
    {isolated ? <WorkerComposer overview={overview} workspace={workspace} machine={m} disabled={!chat || (!resume && (!!chat.pending || !!chat.stale))}
      working={!resume && chat?.working} /> : <form className={full || working ? "grid grid-cols-1 gap-2 rounded-2xl border border-border bg-card p-3 shadow-sm" : "flex gap-2"} onSubmit={event => {
      event.preventDefault();
      send(false);
    }}>
      <div className="flex min-w-0 flex-1 items-end gap-2">
        <textarea ref={composer} name="prompt" rows={full ? 3 : 1} value={prompt} onChange={e => setPrompt(e.target.value)}
          className={full || working ? "min-w-0 flex-1 resize-none px-1 outline-none" : "min-w-0 flex-1 resize-none rounded-lg border border-border px-3 py-1.5"}
          autoFocus={full} maxLength={16000} required readOnly={busy} placeholder="Send a message" aria-label="Message" onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(e.metaKey || e.ctrlKey); }
          }} />
        {!working && <Button aria-label="Send" disabled={!chat || !prompt.trim()} size="icon" className="rounded-full"><ArrowUp /></Button>}
      </div>
      {working && <div className="flex flex-wrap items-center gap-1">
        <span role="status" className="mr-auto text-xs text-muted-foreground">{chat.asks?.length ? "Waiting for input" : "Working…"}</span>
        <Button size="sm" variant="ghost" type="button" onClick={() => update({ op: "interrupt" })}>Stop turn</Button>
        <Button size="sm" variant="outline" type="button" disabled={!prompt.trim()} onClick={() => send(true)}>Queue</Button>
        <Button size="sm" disabled={!prompt.trim()}>Steer</Button>
      </div>}
    </form>}
  </fieldset>;
}
