import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowUp, Atom, Cloud, FolderGit2, Plus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectField } from "@/components/ui/select-field";
import { external, request, type Chat, type Launch, type Machine, type Overview, type Provider, type Resource, type Workspace as Team } from "@/lib/workspaceCloud";
import { providers } from "./Connections";
import { cloudProviders, type CloudProvider } from "@/lib/cloudAccounts";
import type { Run } from "./WorkspaceDialog";

type Props = {
  w: Team; overview: Overview; plan: Overview["plans"][number]; launch: Launch;
  run: Run; connect: (provider: Provider) => void; refresh: () => Promise<void>;
};
type View = "Machines" | "Projects" | "Members" | "Billing";
type Call = (action: string, data?: object) => Promise<{ id: string; url: string; code: string }>;
const row = "flex flex-wrap items-center gap-2 border-b border-border py-3 last:border-0";
const label = { workspace: "Everyone", private: "Only me", specific: "Specific people" };

export default function Workspace({ w, overview, plan, launch, run, refresh, connect }: Props) {
  const [view, setView] = useState<View>(launch.repo && !w.projects.some(p => p.repo === launch.repo) ? "Projects" : "Machines");
  const [creating, setCreating] = useState(launch.kind);
  const [invite, setInvite] = useState("");
  const [selected, setSelected] = useState("");
  const [editing, setEditing] = useState("");
  const [confirm, setConfirm] = useState("");
  useEffect(() => { setInvite(""); }, [w.members.length]);
  const user = overview.user.id;
  const call: Call = (action, data) => request(action, { workspace: w.id, ...data });
  const machine = w.machines.find(m => m.id === selected);
  const sharing = [...w.projects, ...w.machines].find(item => item.id === editing && item.creator === user);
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
  if (machine && machine.state === "running") return <Conversation key={machine.id} m={machine} workspace={w.id} run={run}
    close={() => setSelected("")} access={machine.kind === "atom" && share(machine)} />;
  return <>
    <nav className="flex flex-wrap gap-1 border-b border-border pb-2" aria-label="Workspace sections">
      {(["Machines", "Projects", "Members", "Billing"] as const).map(v =>
        <Button key={v} size="sm" variant={v === view ? "secondary" : "ghost"} aria-pressed={view === v}
          onClick={() => { setConfirm(""); setView(v); }}>{v}</Button>)}
    </nav>
    <div className="min-h-48 py-3">
      {view === "Machines" && (creating ?
        <Create connect={connect} w={w} overview={overview} launch={launch} kind={creating} close={() => setCreating(undefined)}
          submit={data => run(async () => {
            const result = await call("create", data);
            setCreating(undefined); setSelected(result.id); await refresh();
          })} /> :
        <>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="mr-auto font-medium">Cloud machines</h2>
            <Button size="sm" variant="outline" onClick={() => setCreating("task")}><Plus />New task</Button>
            <Button size="sm" onClick={() => setCreating("atom")}><Atom />New Cloud Atom</Button>
          </div>
          {!w.machines.length && <p className="mx-auto max-w-xs py-10 text-center text-muted-foreground">Start a private task or create an Atom you can share with your team.</p>}
          {w.machines.map(m => <div key={m.id} className={row}>
            {m.kind === "atom" ? <Atom className="size-4" /> : <Cloud className="size-4" />}
            <div className="mr-auto min-w-0 flex-1">
              <p className="truncate font-medium">{m.name}</p>
              <p className="truncate text-xs text-muted-foreground">{m.state} · {cloudProviders[m.harness as CloudProvider]?.name} · {m.size}
                {m.project && " · " + w.projects.find(p => p.id === m.project)?.repo}
                {m.deadline && " · stops " + new Date(m.deadline * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p>
            </div>
            {confirm === m.id ? <>
              <Button size="xs" variant="ghost" onClick={() => setConfirm("")}>Cancel</Button>
              <Button size="xs" variant="destructive" onClick={() => act("delete", { id: m.id })}>Delete permanently</Button>
            </> : <>
              {m.kind === "atom" && share(m)}
              {m.state === "running" && <>
                <Button size="xs" variant="outline" onClick={() => setSelected(m.id)}>Open</Button>
                <Button size="xs" variant="ghost" onClick={() => act("stop", { id: m.id })}>Stop</Button>
              </>}
              {m.state === "stopped" && <>
                {m.needsKey ? <span className="text-muted-foreground">{m.creator === user ?
                  <Button type="button" size="xs" variant="outline" onClick={() => connect(m.modelProvider)}>Connect {providers[m.modelProvider].label}</Button> : "Waiting for the owner to connect"}</span> :
                  <Button size="xs" variant="outline" onClick={() => act("resume", { id: m.id })}>Resume</Button>}
                {m.creator === user && <Button size="xs" variant="ghost" onClick={() => setConfirm(m.id)}>Delete</Button>}
              </>}
            </>}
          </div>)}
        </>)}
      {view === "Projects" && <>
        <form className="flex gap-2" onSubmit={e => {
          e.preventDefault();
          const form = e.currentTarget;
          const repo = new FormData(form).get("repo");
          run(async () => { await call("project", { repo }); form.reset(); await refresh(); if (creating) setView("Machines"); });
        }}>
          <Input name="repo" required aria-label="GitHub repository" defaultValue={launch.repo} placeholder="owner/repository" />
          <Button>Add project</Button>
        </form>
        <p className="mt-2 text-xs text-muted-foreground">Each machine gets a separate checkout. Connect GitHub to clone private repositories.</p>
        {w.projects.map(p => <div key={p.id} className={row}><FolderGit2 className="size-4" /><span className="mr-auto truncate">{p.repo}</span>{share(p)}</div>)}
      </>}
      {view === "Members" && <>
        {w.owner && <Button size="sm" onClick={() => run(async () => setInvite((await call("invite")).code))}>Create invite code</Button>}
        {invite && <div className="mt-3 grid gap-1">
          <Input readOnly value={invite} aria-label="Invite code" onFocus={e => e.target.select()} />
          <p className="text-xs text-muted-foreground">Share privately. Each code works once and expires in 24 hours.</p>
        </div>}
        {w.members.map(p => <div key={p.id} className={row}><span className="mr-auto truncate">{p.name}{p.id === user && " (you)"} <span className="text-muted-foreground">{p.email}</span></span>
          {w.owner && p.id !== user && (confirm === p.id ?
            <><Button size="xs" variant="ghost" onClick={() => setConfirm("")}>Cancel</Button>
              <Button size="xs" variant="destructive" onClick={() => act("remove", { member: p.id })}>Confirm removal</Button></> :
            <Button size="xs" variant="outline" onClick={() => setConfirm(p.id)}>Remove</Button>)}
        </div>)}
      </>}
      {view === "Billing" && <div className="grid gap-3">
        <h2 className="font-medium">{plan.name} · ${plan.dollars}/month</h2>
        <p>{plan.minutes.toLocaleString("en-US")} shared machine minutes for unlimited members. No per-seat fee.</p>
        <p className="text-muted-foreground">{Math.ceil(w.used / 60)} minutes used. {Math.ceil((w.reserved - w.used) / 60)} reserved for active machines.
          {w.expires && " Period ends " + new Date(w.expires * 1000).toLocaleDateString() + "."}</p>
        {w.owner && <Button className="justify-self-start" variant="outline" onClick={() => run(async () => {
          await external((await call("portal")).url);
        })}>Manage subscription</Button>}
      </div>}
    </div>
    <footer className="flex justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
      <span>{plan.name}</span><span className="tabular-nums">{available.toLocaleString("en-US")} machine minutes available</span>
    </footer>
  </>;
}

function Create({ connect, w, overview, launch, kind, close, submit }: Pick<Props, "connect" | "w" | "overview" | "launch"> & {
  kind: string; close: () => void; submit: (data: object) => void;
}) {
  const [project, setProject] = useState(w.projects.find(p => p.repo === launch.repo)?.id ?? "");
  const [size, setSize] = useState(overview.sizes[0].id);
  const atom = kind === "atom";
  const choices = Object.entries(overview.agents).flatMap(([harness, ids]) => ids.map(modelProvider => ({
    harness, modelProvider, value: harness + "/" + modelProvider,
    label: cloudProviders[harness as CloudProvider].name + (ids.length > 1 ? " · " + providers[modelProvider].label : ""),
  })));
  const [agent, setAgent] = useState(() => (choices.find(c => overview.connections.includes(c.modelProvider)) ?? choices[0]).value);
  const { harness, modelProvider } = choices.find(c => c.value === agent)!;
  const connected = overview.connections.includes(modelProvider);
  return <form className="grid gap-3" onSubmit={e => {
    e.preventDefault();
    if (connected) submit({ kind, size, project, harness, modelProvider, ...Object.fromEntries(new FormData(e.currentTarget)) });
  }}>
    <h2 className="font-medium">{atom ? "New Cloud Atom" : "New private task"}</h2>
    <Input name="name" autoFocus required maxLength={atom ? 80 : 16000} defaultValue={atom ? launch.name : ""}
      aria-label={atom ? "Atom name" : "Task"} placeholder={atom ? "Name your Atom" : "What should the agent do?"} />
    <div className="grid gap-2 sm:grid-cols-2">
      <SelectField label="Project" value={project} onChange={setProject}
        options={[{ value: "", label: "No project" }, ...w.projects.map(p => ({ value: p.id, label: p.repo }))]} />
      <SelectField label="Machine size" value={size} onChange={setSize}
        options={overview.sizes.map(s => ({ value: s.id, label: `${s.cpu} CPU / ${s.ram} GB · ${s.weight}× minutes` }))} />
    </div>
    {!overview.local && <SelectField label="Agent" value={agent} options={choices} onChange={setAgent} />}
    {!connected && <Button type="button" className="justify-self-start" variant="outline" size="sm" onClick={() => connect(modelProvider)}>Connect {providers[modelProvider].label}</Button>}
    <p className="text-xs text-muted-foreground">{overview.local ? "Local test agent. No provider charges." :
      "Your agent uses your connection through Carbon’s proxy. Everyone you give access can use your model budget."} Machines stop after 30 minutes or when the allowance runs out.</p>
    <div className="flex justify-end gap-2">
      <Button type="button" variant="ghost" onClick={close}>Cancel</Button>
      <Button disabled={!connected}>{atom ? "Create private Atom" : "Start task"}</Button>
    </div>
  </form>;
}

function Access({ w, item, close, save }: { w: Team; item: Resource; close: () => void; save: (audience: string, users: string[]) => void }) {
  const [audience, setAudience] = useState(item.audience);
  const [users, setUsers] = useState(item.users);
  return <div className="grid gap-4">
    <h2 className="font-medium">Who has access?</h2>
    <SelectField label="Access" value={audience} onChange={setAudience}
      options={([ "private", "specific", "workspace" ] as const).map(value => ({ value, label: label[value] }))} />
    {audience === "specific" && <div className="grid gap-2">
      {w.members.length === 1 && <p>Invite a teammate in Members first.</p>}
      {w.members.filter(p => p.id !== item.creator).map(p => <label key={p.id} className="flex items-center gap-2">
        <input type="checkbox" checked={users.includes(p.id)} onChange={e => setUsers(e.target.checked ? [...users, p.id] : users.filter(id => id !== p.id))} />
        {p.name} <span className="text-muted-foreground">{p.email}</span>
      </label>)}
    </div>}
    <p className="text-xs text-muted-foreground">An Atom’s chat and tasks are visible to people with access to both the Atom and its project. They can message it using the owner’s model connection.</p>
    <div className="flex justify-end gap-2">
      <Button variant="ghost" onClick={close}>Cancel</Button>
      <Button onClick={() => save(audience, users)}>Save access</Button>
    </div>
  </div>;
}

function Conversation({ m, workspace, run, close, access }: { m: Machine; workspace: string; run: Run; close: () => void; access: React.ReactNode }) {
  const [chat, setChat] = useState<Chat>();
  const [task, setTask] = useState("");
  const [error, setError] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const id = m.id;
  useEffect(() => {
    let live = true;
    let timer: number;
    async function read() {
      try {
        const data = await request<Chat>("read", { workspace, id, task: task || null });
        if (live) { setChat(data); setError(""); }
      } catch (e) {
        if (live) { setChat(undefined); setError(e instanceof Error ? e.message : "Couldn’t load the conversation."); }
      }
      if (live) timer = window.setTimeout(read, 2000);
    }
    void read();
    return () => { live = false; clearTimeout(timer); };
  }, [workspace, id, task]);
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [chat?.messages.length]);
  return <div className="grid min-w-0 gap-3">
    <div className="flex items-center gap-2"><Button variant="ghost" size="icon-sm" aria-label="Back to machines" onClick={close}><ArrowLeft /></Button>
      <h2 className="mr-auto truncate font-medium">{m.name}</h2>{access}</div>
    {!!chat?.tasks.length && <SelectField label="Conversation" value={task} onChange={value => { setChat(undefined); setTask(value); }}
      options={[{ value: "", label: "Atom" }, ...chat.tasks.map(t => ({ value: t.id, label: t.title }))]} />}
    <div role="log" ref={log} className="flex h-[36dvh] flex-col gap-3 overflow-y-auto rounded-xl bg-muted/50 p-3 select-text">
      {error || !chat ? <p>{error || "Loading…"}</p> : !chat.messages.length ?
        <p className="text-muted-foreground">Waiting for a reply…</p> : chat.messages.map((msg, i) =>
        <p key={i} className={`max-w-[90%] whitespace-pre-wrap wrap-anywhere ${msg.role === "user" ? "self-end rounded-xl bg-card px-3 py-2" : ""}`}>{msg.text}</p>)}
      {chat?.working && !!chat.messages.length && <span role="status" className="text-xs text-muted-foreground">Working…</span>}
    </div>
    <form className="flex gap-2" onSubmit={event => {
      event.preventDefault();
      if (error) return;
      const form = event.currentTarget;
      const prompt = new FormData(form).get("prompt");
      run(async () => {
        await request("send", { workspace, id, task: task || null, prompt });
        form.reset();
      });
    }}>
      <Input name="prompt" required disabled={!!error} placeholder="Send a message" aria-label="Message" />
      <Button aria-label="Send" disabled={!!error} size="icon"><ArrowUp /></Button>
    </form>
  </div>;
}
