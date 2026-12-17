import { useContext, useMemo, useState, type ComponentProps, type ContextType } from "react";
import { ArrowUpRight, Cloud, FolderMinus, Inbox, Laptop, Server, MessageCircle, MessagesSquare, Search, UserRoundX } from "lucide-react";
import { WorkspacePreview, type PreviewHomeRowProps, type PreviewSearchProps } from "@/components/WorkspacePreview";
import { RowAge, ThreadContent, ThreadPull } from "@/components/sidebar/ThreadContent";
import { prStateLabel } from "@/components/PrStateIcon";
import AtomAvatar from "@/components/atoms/AtomAvatar";
import type { Atom } from "@/components/atoms/types";
import AgentIcon from "@/components/AgentIcon";
import CrewAvatar from "@/components/CrewAvatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ThreadActivity } from "./ThreadActivity";
import { ThreadHero, WorkspaceIdentity } from "./ThreadHero";
import { ThreadSearch } from "./ThreadSearch";
import { ToastStack } from "./ToastStack";
import { basename } from "@/lib/format";
import { projectOf } from "@/lib/projectFolders";
import { sessionBranch } from "@/lib/pr";
import { serverName } from "@/lib/servers";
import { LOCAL, serverOfPath } from "@/lib/transport";
import { similar, useSessionDerived } from "@/lib/sessionStore";
import { modCaps, registryHolder, useMods } from "@/lib/digitChords";
import type { SessionIndexItem as Thread } from "@/types/events";
import "./threads.css";
import { WorkspaceData } from "./data";
export { WorkspaceData } from "./data";
import { questions } from "./Decisions";

type UI = NonNullable<ContextType<typeof WorkspacePreview>>;
function useData() { return useContext(WorkspaceData)!; }

function children(items: Thread[], id: string) {
  return items.filter(t => t.parentSessionId === id && !t.archived);
}

function Machine({ sessionId, display }: ComponentProps<UI["Machine"]>) {
  const { items } = useData();
  const item = items.find(t => t.sessionId === sessionId);
  if (!item) return null;
  const server = serverOfPath(item.cwd);
  const Icon = server === LOCAL ? Laptop : server.startsWith("cloud-") ? Cloud : Server;
  return <><Icon className="size-3 shrink-0 text-muted-foreground" aria-label={serverName(server)} />
    {display === "summary" && serverName(server)}</>;
}

function Badge({ sessionId, size }: ComponentProps<UI["Badge"]>) {
  const { atoms } = useData();
  const atom = atoms.find(a => a.sessionId === sessionId);
  return atom ? <AtomAvatar look={atom.look} size={size ?? 16} presence="idle" /> : <CrewAvatar sessionId={sessionId} size={size} lazy />;
}

function SessionPreview({ sessionId, jumpSlot }: ComponentProps<UI["SessionPreview"]>) {
  const { items, atoms, projects, prFor } = useData();
  const mods = useMods("session.jump");
  const item = items.find(t => t.sessionId === sessionId);
  const atom = atoms.find(a => a.sessionId === sessionId);
  const agents = useSessionDerived(sessionId, events => events.flatMap(({payload, ts}) =>
    payload.type === "subagent_started" ? [{ title: payload.description || payload.label, ts }] : []).reverse(), similar);
  if (!item && !atom) return null;
  const crew = children(items, sessionId);
  const prs = (item ? [item, ...crew] : crew).flatMap(t => {
    const pr = prFor(t.projectPath, sessionBranch(t));
    return pr ? [{ pr, t }] : [];
  });
  return <div className="managed-preview scrollbar-overlay grid w-96 max-w-[calc(100vw-2rem)] grid-cols-1 gap-1 overflow-y-auto rounded-2xl border bg-popover px-4 py-3 text-xs shadow-lg">
    <div className="flex items-center gap-2"><Badge sessionId={sessionId} size={16} />
      <span className="truncate">{item?.branch || atom?.name}</span>
      {jumpSlot !== undefined && !registryHolder(mods, jumpSlot) && <kbd className="ml-auto rounded bg-foreground/10 px-1">{modCaps(mods).join("")}{(jumpSlot+1)%10}</kbd>}
    </div>
    <p className="managed-title text-ui wrap-anywhere">{atom?.name ?? item?.title}</p>
    {atom?.role && <p className="wrap-anywhere">{atom.role}</p>}
    {item && <div className="flex flex-wrap items-center gap-2"><Inbox size={12} />{projectOf(projects, item.projectPath)?.name || basename(item.projectPath)}
      <Machine sessionId={sessionId} display="summary" /><AgentIcon harness={item.harness} className="size-3" />{item.model}</div>}
    {!!prs.length && <h4 className="mt-2">Pull requests</h4>}
    {prs.slice(0,3).map(({pr,t}) => <div key={t.sessionId} className="flex items-center gap-2"><ThreadPull pr={pr} /><span className="managed-title truncate">{t.title}</span></div>)}
    {!!crew.length && <h4 className="mt-2">Threads</h4>}
    {crew.slice(0,3).map(t => <div key={t.sessionId} className="managed-title flex items-center gap-2"><MessageCircle size={12} /><span className="truncate">{t.title}</span></div>)}
    {crew.length > 3 && <span>{crew.length - 3} more</span>}
    {!!agents.length && <h4 className="mt-2">Subagents</h4>}
    {agents.slice(0,3).map(({title,ts},i) => <div key={i} className="flex gap-2"><span className="managed-title truncate">{title}</span><RowAge iso={ts} /></div>)}
  </div>;
}

function SearchMenu(props: PreviewSearchProps) {
  const data = useData();
  return <ThreadSearch {...props} managed={id => children(data.items,id)} code={t => t.branch}
    files={item => item.sessionId === data.selected ? data.files : []}
    pulls={item => {
      const pr = data.prFor(item.projectPath, sessionBranch(item));
      return pr ? [{ number: pr.number, title: item.title }] : [];
    }} />;
}

function ThreadPanel({ sessionId, onOpen, onArchive, onDetach, transcript }: ComponentProps<UI["ThreadPanel"]>) {
  const { items, status, error, prFor } = useData();
  const dock = useContext(WorkspacePreview)!.threadDock;
  const [query, setQuery] = useState("");
  const active = dock.active(sessionId);
  const list = children(items, sessionId);
  if (active) return <div className="flex min-h-0 flex-1 flex-col">
    {transcript(active)}
    <Button variant="ghost" onClick={() => onOpen(active)}>Open thread <ArrowUpRight /></Button>
  </div>;
  const matches = list.filter(t => (t.title + " " + t.branch).toLowerCase().includes(query.toLowerCase()));
  const group = (t: Thread) => (status[t.sessionId] ?? t.status) === "in_progress" ? "Working" : "Ready";
  return <div className="min-h-0 flex-1 overflow-auto p-2">
    <label className="flex items-center gap-2 px-2"><Search size={14}/><Input placeholder="Search threads" value={query} onChange={e => setQuery(e.target.value)} /></label>
    {!matches.length && <p className="p-6 text-center text-ui text-muted-foreground">{query ? "No matching threads" : "No threads yet"}</p>}
    {["Working","Ready"].map(name => {
      const rows = matches.filter(t => group(t) === name);
      return !!rows.length && <details key={name} open className="mt-2">
        <summary className="cursor-pointer rounded-full bg-muted px-3 py-2 text-ui">{name} · {rows.length}</summary>
        {rows.map(t => {
          const pr = prFor(t.projectPath, sessionBranch(t));
          return <div key={t.sessionId} className="group mt-0.5 flex items-center gap-0.5 rounded-lg px-2 hover:bg-muted">
          <button className="min-w-0 flex-1 py-1.5 text-left text-ui" onClick={() => dock.inspect(t.sessionId)}>
            <span className="block truncate">{t.title}</span>
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              {t.branch && <span className="truncate">{t.branch}</span>}
              {pr && <ThreadPull pr={pr} />}
              <AgentIcon harness={t.harness} className="size-3 shrink-0"/><span className="truncate">{t.model}</span>
            </span>
          </button>
          <div className="hidden group-hover:flex group-focus-within:flex">
            <Button size="icon-xs" variant="ghost" aria-label="Open thread" onClick={() => onOpen(t.sessionId)}><ArrowUpRight /></Button>
            <Button size="icon-xs" variant="ghost" aria-label="Detach thread" onClick={() => void onDetach(t.sessionId).catch(e => error(String(e)))}><UserRoundX /></Button>
            <Button size="icon-xs" variant="ghost" aria-label="Archive thread" disabled={name === "Working"} onClick={() => void onArchive(t.sessionId).catch(e => error(String(e)))}><FolderMinus /></Button>
          </div>
          <span className="text-xs text-muted-foreground group-hover:hidden group-focus-within:hidden">{name === "Working" ? <ThreadActivity sessionId={t.sessionId} /> : <RowAge iso={t.modified} />}</span>
        </div>;
        })}
      </details>;
    })}
  </div>;
}

function Notices({ cards }: ComponentProps<UI["Notices"]>) { return <ToastStack cards={cards} design="Stack" />; }

const subscribe = () => () => {};
export function useDesktopWorkspace(atoms: Atom[] | undefined, items: Thread[]) {
  const [tabs,setTabs] = useState<Record<string, { ids: string[]; selected?: string }>>({});
  return useMemo((): UI => {
    const isAtom = (id: string) => !!atoms?.some(a => a.sessionId === id);
    const isManaged = (t: Thread) => !!t.parentSessionId && !t.archived && isAtom(t.parentSessionId);
    const select = (owner: string, selected?: string) => setTabs(prev => {
      const ids = prev[owner]?.ids ?? [];
      return { ...prev, [owner]: { ids: selected && !ids.includes(selected) ? [...ids,selected] : ids, selected } };
    });
    const active = (owner: string) => items.find(t => t.parentSessionId === owner && !t.archived && t.sessionId === tabs[owner]?.selected)?.sessionId;
    return {
      demo: false, question: questions, Hero: ThreadHero, Search: SearchMenu, Activity: ThreadActivity, SessionPreview, Machine, Badge, HomeRow,
      Settings: WorkspaceIdentity, Notices, ThreadPanel, isAtom, isManaged, atomSession: id => atoms?.find(a => a.id === id)?.sessionId,
      pullTab: () => undefined,
      threadDock: {
        subscribe, version: () => tabs, active, list: select,
        inspect(id) {
          const t = items.find(t => t.sessionId === id);
          if (!t || !isManaged(t)) return;
          select(t.parentSessionId!,id);
          return t.parentSessionId!;
        },
        tabs(owner) {
          const ids = tabs[owner]?.ids ?? [];
          const current = active(owner);
          return [{ key: "threads", label: "Threads", icon: <MessagesSquare size={14}/>, active: !current,
            pick: () => select(owner), close: () => select(owner) },
            ...children(items, owner).filter(t => ids.includes(t.sessionId)).map(t => ({
              key: "thread:" + t.sessionId, label: t.title, icon: <MessageCircle size={14}/>, active: current === t.sessionId,
              pick: () => select(owner,t.sessionId),
              close: () => setTabs(prev => ({ ...prev, [owner]: { ids: ids.filter(id => id !== t.sessionId), selected: current === t.sessionId ? undefined : current } })),
            }))];
        },
      },
    };
  }, [atoms,items,tabs]);
}

function HomeRow({ kind, session, status, asking, pr, onClick }: PreviewHomeRowProps) {
  const { sessionId, projectPath, modified } = session;
  const project = projectOf(useData().projects, projectPath);
  const name = project?.name || basename(projectPath);
  const pull = pr && <ThreadPull pr={pr} />;
  const checks = pr?.state === "OPEN" && pr.checksState === "RUNNING" ? "Checks running"
    : pr?.state === "OPEN" && pr.checksState === "FAILING" ? "Checks failing"
    : pr && prStateLabel(pr);
  return (
    <button type="button" onClick={onClick}
      className="relative flex w-full cursor-pointer items-center rounded-md px-2.5 py-1.5 text-left outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50">
      {(asking || status === "completed") && <span role="img" aria-label={asking ? "Waiting for you" : "Unread"}
        className={`absolute left-0.5 h-1.5 w-0.5 rounded-full ${asking ? "bg-accent-command" : "bg-accent-add"}`} />}
      <ThreadContent name={name} project={project}
        preview={kind === "pr" && checks ? `${name} · ${checks}` : undefined}
        harness={session.harness} server={serverOfPath(session.cwd)} machine={serverName(serverOfPath(session.cwd))}
        machineIcon={<Machine sessionId={sessionId} display="icon" />}
        pinned={kind === "thread" && session.pinned}
        title={<span className="thread-fade min-w-0 flex-1 text-sm leading-5">{session.title}</span>}
        status={kind === "pr" ? pull : asking || status === "in_progress"
          ? <ThreadActivity sessionId={sessionId} state={asking ? "waiting" : "working"} label={asking ? "Waiting" : "Working"} />
          : <time dateTime={modified} className="shrink-0 text-xs text-muted-foreground/75"><RowAge iso={modified} /></time>}
        pull={kind === "thread" && pull} />
    </button>
  );
}
