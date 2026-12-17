import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowUpRight, Check, Folder, FolderMinus, Inbox, ListFilter, Search, Send, SlidersHorizontal, ChevronRight, MessageCircle, MessagesSquare, Plus, Square, UserRoundX } from "lucide-react";
import { useBoardOwner } from "@/components/board/BoardOwner";
import ProfileAvatar from "@/components/profile/ProfileAvatar";
import ChatInput from "@/components/ChatInput";
import ComposerToolbar, { AddContext } from "@/components/composer/ComposerToolbar";
import DictateControl from "@/components/composer/DictateControl";
import { NO_PLACE } from "@/components/canvases/CanvasComposer";
import { restoreAttachments } from "@/hooks/useAttachments";
import { readAtomReply } from "@/hooks/useAtomReply";
import { formatAtomReply } from "@/lib/atomReply";
import { appendToDraft } from "@/hooks/useDraft";
import { setSessions, useSessionDerived } from "@/lib/sessionStore";
import AgentIcon from "@/components/AgentIcon";
import type { PreviewHomeRowProps } from "@/components/WorkspacePreview";
import { RowAge, ThreadContent, ThreadPull } from "@/components/sidebar/ThreadContent";
import PrStateIcon, { prStateLabel } from "@/components/PrStateIcon";
import { projectOf } from "@/lib/projectFolders";
import { serverOfPath } from "@/lib/transport";
import { modCaps, registryHolder, useMods } from "@/lib/digitChords";
import { organization } from "@/lib/taskOptions";
import { basename } from "@/lib/format";
import { models } from "./composerModels";
import AtomAvatar from "@/components/atoms/AtomAvatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import pullAuthor from "./pullAuthor.jpg";
import type { workspacePulls } from "./threadWorkspace";
import type { SessionIndexItem as Thread } from "@/types/events";
import ComposerMachine from "./ComposerMachine";
import { ThreadActivity } from "@/components/workspace/ThreadActivity";
import type { Team } from "./threadTeam";

type Selection = { sessionId: string };
type Action = { type: "start" | "message"; thread: Thread };

type ManagedPull = ReturnType<typeof workspacePulls>[number];

function PullNumber({ pr, extra = 0 }: { pr: ManagedPull; extra?: number }) {
  const pending = pr.state === "OPEN" && pr.checksState === "RUNNING";
  return (
    <span className="managed-number inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
      <PrStateIcon pr={pr} className={pending ? "size-3 text-accent-command" : "size-3"} />
      #{pr.number}{extra > 0 && ` +${extra}`}
    </span>
  );
}

function ManagedModel({ thread }: { thread: Thread }) {
  const { harness, model } = thread;
  const choice = models[harness].find(m => m.id === model);
  const claude = choice?.provider === "anthropic";
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap">
      {claude ? <svg className="size-3 shrink-0" viewBox="0 0 24 24" aria-hidden fill="currentColor">
        <path d="M0 20 6.4 4h4.3l6.5 16h-4.4l-1.3-3.6h-6L4.2 20Zm6.6-7h3.8L8.5 7.9ZM13 4h4.4L24 20h-4.4Z" />
      </svg> : <AgentIcon harness={harness} className="size-3" />}
      {claude && "Claude "}{choice?.label ?? model}
    </span>
  );
}

function OwnerAvatar() {
  const owner = useBoardOwner();
  return <ProfileAvatar name={owner?.name ?? ""} avatar={owner?.avatar ?? null}
    label={owner?.name || "You"} size={16} className="managed-user rounded-[5px] font-normal" />;
}

function PreviewList<T>({ title, items, children }: {
  title: string; items: T[]; children: (item: T) => ReactNode;
}) {
  if (!items.length) return null;
  return <section className="mt-2.5">
    <h4 className="mb-1 text-[11px]">{title}</h4>
    {items.slice(0, 3).map(children)}
    {items.length > 3 && <div className="mt-1 text-[11px]">{items.length - 3} more</div>}
  </section>;
}

const sideInput = () => {};
export function threadTeamUI(team: Team, pullsFor: (thread: Thread) => ReturnType<typeof workspacePulls>) {
  function useThread(id: string) {
    useSyncExternalStore(team.subscribe, team.version);
    return team.byId(id);
  }

  function SessionPreview({ sessionId, jumpSlot }: Selection & { jumpSlot?: number }) {
    const thread = useThread(sessionId);
    const mods = useMods("session.jump");
    useSessionDerived(sessionId, events => events.filter(e => e.payload.type === "subagent_started").length);
    if (!thread) return null;
    const atom = team.atomFor(sessionId);
    const project = team.projectFor(thread);
    const { id, name: machineName, icon: MachineIcon } = team.machine(sessionId);
    const pulls = pullsFor(thread);
    const agents = team.agentHistory(sessionId);
    const children = atom ? team.threads(sessionId).sort((a, b) => b.modified.localeCompare(a.modified)) : [];
    const labels = organization()[sessionId];
    return <div className="managed-preview scrollbar-overlay grid w-96 max-w-[calc(100vw-2rem)] grid-cols-1 gap-1 overflow-y-auto rounded-2xl border bg-popover px-4 py-3 text-xs leading-4 shadow-lg">
      <div className="flex items-center gap-1.5">
        <OwnerAvatar />
        {atom ? <AtomAvatar look={atom.look} size={16} presence={team.busy(thread) ? "working" : "idle"} railIcon />
          : team.busy(thread) && <ThreadActivity sessionId={sessionId} label="Working" />}
        {team.code(thread)}
        {jumpSlot !== undefined && !registryHolder(mods, jumpSlot) &&
          <kbd className="ml-auto rounded bg-foreground/10 px-1 font-sans text-muted-foreground">{modCaps(mods).join("")}{(jumpSlot + 1) % 10}</kbd>}
      </div>
      <div className="managed-title text-ui leading-5 wrap-anywhere">{atom?.name ?? thread.title}</div>
      {atom?.role && <div className="text-muted-foreground wrap-anywhere">{atom.role}</div>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex min-w-0 items-center gap-1"><Inbox className="size-3 shrink-0" />
          <span className="truncate">{project?.name || basename(thread.projectPath)}</span></span>
        <span className="inline-flex items-center gap-1"><MachineIcon className="size-3" />{id === "local" ? "Local" : machineName}</span>
        <ManagedModel thread={thread} />
      </div>
      {labels && (labels.folders.length > 0 || labels.tags.length > 0) && <div className="flex flex-wrap gap-2 wrap-anywhere">
        {labels.folders.map(name => <span key={name} className="flex items-center gap-1"><Folder className="size-3" />{name}</span>)}
        {labels.tags.map(name => <span key={"tag-" + name}>#{name}</span>)}
      </div>}
      <PreviewList title="Pull requests" items={pulls}>
        {pr => <div key={pr.number} className="flex h-[26px] items-center gap-2">
          <PullNumber pr={pr} />
          <span className="managed-title thread-fade min-w-0 flex-1 text-ui leading-5">{pr.title}</span>
          <span className="flex gap-1 tabular-nums"><span className="text-accent-add">+{pr.additions}</span>
            <span className="text-destructive">−{pr.deletions}</span></span>
          <ProfileAvatar name={pr.author} avatar={pullAuthor} size={16} label={pr.author} />
        </div>}
      </PreviewList>
      <PreviewList title="Threads" items={children}>
        {child => <div key={child.sessionId} className="flex h-7 items-center gap-2">
          <span className="grid size-4 shrink-0 place-items-center">
            {team.busy(child) ? <ThreadActivity sessionId={child.sessionId} label="Working" /> : <MessageCircle size={13} />}
          </span>
          <span className="managed-title thread-fade flex-1 text-ui leading-5">{child.title}</span>
        </div>}
      </PreviewList>
      <PreviewList title="Subagents" items={agents}>
        {agent => <div key={agent.id} className="mt-2 grid grid-cols-[16px_1fr] items-center gap-x-2">
          <MachineIcon className="managed-title size-3.5 justify-self-center" />
          <span className="managed-title thread-fade text-ui leading-5">{agent.title}</span>
          <div className="col-start-2 flex flex-wrap items-center gap-x-2">
            <ManagedModel thread={thread} />
            <span>Subagent {agent.number}</span>
            <RowAge iso={agent.ts} />
          </div>
        </div>}
      </PreviewList>
    </div>;
  }

  function Badge({ sessionId, size = 18 }: Selection & { size?: number }) {
    const t = team.byId(sessionId);
    const atom = team.atomFor(sessionId) ?? team.atomFor(t?.parentSessionId ?? null);
    return atom ? <Tooltip>
      <TooltipTrigger asChild>
        <span role="img" aria-label={atom.name} className="shrink-0">
          <AtomAvatar look={atom.look} size={size} presence="idle" railIcon />
        </span>
      </TooltipTrigger>
      <TooltipContent>{atom.name}</TooltipContent>
    </Tooltip> : <MessageCircle className="shrink-0 text-muted-foreground" size={size} />;
  }

  function ActionDialog({ action, source, close }: { action: Action; source: Thread; close: () => void }) {
    const { type, thread } = action;
    const [text, setText] = useState("");
    const [project, setProject] = useState(team.projects[0]);
    const recipients = team.index.filter(t => !t.archived && t !== source);
    const [recipient, setRecipient] = useState(thread === source ? recipients[0] : thread);
    const title = type === "start" ? "Start a thread" : "Message a thread";
    const submit = type === "start" ? "Start thread" :
      recipient && team.busy(recipient) ? "Queue message" : "Send message";
    const choices = type === "start" ? team.projects.map(p => ({ value: p.path, label: p.name })) :
      recipients.map(t => ({ value: t.sessionId, label: t.title }));
    const valid = text.trim() && (type === "start" || recipients.includes(recipient));
    return <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent aria-describedby={undefined} className="max-w-md rounded-3xl">
        <DialogTitle>{title}</DialogTitle>
        <form className="grid min-w-0 gap-4" onSubmit={event => {
          event.preventDefault();
          if (!valid) return;
          if (type === "start") team.start(team.atomFor(source.sessionId)!, project, text.trim());
          if (type === "message") {
            const queued = team.busy(recipient);
            team.message(source, recipient, text.trim());
            team.notify(recipient, queued ? "Message queued" : "Message sent", "message");
          }
          close();
        }}>
          <Input autoFocus aria-label={type === "message" ? "Message" : "Task"} value={text}
            placeholder={type === "message" ? "Write a message…" : "What should it work on?"}
            onChange={event => setText(event.target.value)} />
          <div className="flex min-w-0 items-center gap-2 text-ui">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" className="min-w-0 shrink rounded-full text-muted-foreground">
                  {type === "start" ? "Project" : "To"}
                  <span className="truncate text-foreground">{type === "start" ? project.name : recipient?.title}</span>
                  <ChevronRight className="size-3 rotate-90" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-64 max-w-80 overflow-y-auto">
                {choices.map(({ value, label }, i) => <DropdownMenuItem key={value}
                  onSelect={() => type === "start" ? setProject(team.projects[i]) : setRecipient(recipients[i])}>
                  <span className="truncate">{label}</span>
                </DropdownMenuItem>)}
              </DropdownMenuContent>
            </DropdownMenu>
            <Button size="sm" className="ml-auto rounded-full" disabled={!valid}>{submit}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>;
  }

  const openTabs = new Map<string, { ids: string[]; active?: string; listClosed?: boolean }>();
  function select(id: string, child?: Thread) {
    const current = openTabs.get(id)?.ids ?? [];
    const active = child?.sessionId;
    const ids = active && !current.includes(active) ? [...current, active] : current;
    openTabs.set(id, { ids, active, listClosed: !!child && openTabs.get(id)?.listClosed });
    team.refresh();
  }
  function closeTab(id: string, key: string) {
    const state = openTabs.get(id);
    if (!state || !state.ids.includes(key)) return;
    state.ids = state.ids.filter(t => t !== key);
    if (state.active === key) state.active = undefined;
    team.refresh();
  }
  const threadDock = {
    version: team.version, subscribe: team.subscribe,
    list: (id: string) => select(id),
    active: (id: string) => openTabs.get(id)?.active,
    inspect(id: string) {
      const child = team.byId(id);
      const owner = team.atomFor(child?.parentSessionId ?? null);
      if (!owner || !child || (child.archived && !team.reports.includes(child))) return;
      select(owner.sessionId, child);
      return owner.sessionId;
    },
    tabs(id: string) {
      const state = openTabs.get(id);
      const children = (state?.ids ?? []).flatMap(key => {
        const child = team.byId(key);
        if (!child || (child.archived && !team.reports.includes(child)) || child.parentSessionId !== id) return [];
        const Icon = team.machine(key).icon;
        return [{
          key: "thread:" + key, label: child.title, active: state?.active === key,
          icon: team.busy(child) ? <ThreadActivity sessionId={key} /> : <Icon className="size-3.5 shrink-0" />,
          pick: () => select(id, child),
          close: () => closeTab(id, key),
        }];
      });
      if (state?.listClosed && children.length) return children;
      return [{
        key: "threads", icon: <MessagesSquare className="size-3.5 shrink-0" />, label: "Threads",
        active: !children.some(tab => tab.active),
        pick: () => select(id),
        close() {
          if (!children.length) return;
          const current = openTabs.get(id)!;
          current.listClosed = true;
          current.active ??= current.ids[0];
          team.refresh();
        },
      }, ...children];
    },
  };

  function ManagedComposer({ thread }: { thread: Thread }) {
    const { sessionId, harness, model, cwd } = thread;
    const files = useRef<HTMLInputElement>(null);
    const [recording, setRecording] = useState(false);
    const busy = thread.status === "in_progress";
    function pick(settings: Partial<Pick<Thread, "model" | "harness" | "effort" | "permissionMode" | "fast">>) {
      Object.assign(thread, settings);
      setSessions(prev => prev.map(s => s.sessionId === sessionId ? { ...s, ...settings } : s));
      team.refresh();
    }
    return <div className="managed-composer shrink-0">
      <input ref={files} hidden type="file" multiple onChange={event => {
        restoreAttachments(sessionId, Array.from(event.target.files ?? [], file => ({
          name: file.name, path: cwd + "/" + file.name, size: file.size, mimeType: null, isImage: false, preview: null,
        })));
        event.target.value = "";
      }} />
      <ChatInput sessionId={sessionId} cwd={cwd} sessions={team.index}
        canvasInputRef={sideInput} busy={busy}
        inlineContext={<AddContext onAttach={() => files.current?.click()} />}
        held={team.moving.has(sessionId) ? "Moving…" : null}
        onStop={() => team.stop(sessionId)}
        onSend={(text, attachments) => {
          const message = [text, ...attachments.map(file => "@" + file.name)].filter(Boolean).join(" ");
          team.send(thread, formatAtomReply(readAtomReply(sessionId), message));
        }}
        dictating={recording}
        onCancelRecording={() => { setRecording(false); return recording; }}
        dictation={<DictateControl state={recording ? "recording" : "idle"} level={recording ? 0.45 : 0} savedAudio={null}
          onStart={() => setRecording(true)} onCancel={() => setRecording(false)}
          onStop={() => { setRecording(false); appendToDraft(sessionId, "Run the tests and summarize the results."); }}
          onRetry={() => setRecording(true)} onReveal={() => {}} />}
        toolbar={<ComposerToolbar {...NO_PLACE} server={serverOfPath(cwd)} projectPath={thread.projectPath}
          sessionId={sessionId} isNewSession={false} busy={busy} contextUsage={null}
          conversation={{ branch: thread.branch, tokens: thread.tokens, handoffLocked: team.busy(thread) }}
          harness={harness} models={models[harness]} modelId={model} effort={thread.effort}
          onHarnessChange={next => {
            const first = models[next]?.[0];
            if (first) pick({ harness: next, model: first.id, effort: first.defaultEffort, fast: false });
          }}
          onModelChange={(model, effort) => pick({ model, effort })}
          fast={thread.fast} fastNote={null} onFastChange={fast => pick({ fast })}
          permissionMode={thread.permissionMode} onPermissionModeChange={permissionMode => pick({ permissionMode })}
          loadingModels={false} onRefreshModels={team.refresh} onReloadModels={team.refresh} onSeedProvider={team.refresh} />} />
    </div>;
  }

  function ThreadPanel({ sessionId, onOpen, onDetach, onArchive, transcript }: Selection & {
    onDetach: (id: string) => Promise<void>;
    onArchive: (id: string) => Promise<void>;
    onOpen: (id: string) => void;
    transcript: (id: string) => ReactNode;
  }) {
    const parent = useThread(sessionId);
    const [action, setAction] = useState<Action>();
    const [filter, setFilter] = useState("All");
    const [project, setProject] = useState("");
    const [query, setQuery] = useState<string>();
    const [compact, setCompact] = useState(false);
    const [folded, setFolded] = useState<string[]>([]);
    if (!parent) return null;
    const active = openTabs.get(sessionId)?.active;
    const current = active && team.byId(active);
    const children = team.threads(sessionId);
    const term = query?.trim().toLowerCase();
    const matches = children.filter(t => (!project || t.projectPath === project) &&
      (!term || [team.code(t), t.title, ...pullsFor(t).map(pr => `#${pr.number} ${pr.title}`)]
        .join(" ").toLowerCase().includes(term)));
    const groups = ["Working", "Ready", "Stopped"].map(name => ({
      name, items: matches.filter(t => (team.busy(t) ? "Working" : team.status(t) === "Stopped" ? "Stopped" : "Ready") === name),
    })).filter(group => group.items.length);
    const selected = groups.some(g => g.name === filter) ? filter : "All";
    const iconButton = (label: string, icon: ReactNode, onClick: () => void, disabled = false) =>
      <Tooltip><TooltipTrigger asChild>
        <Button size="icon-xs" variant="ghost" aria-label={label} disabled={disabled} className="rounded-full text-muted-foreground hover:text-foreground"
          onClick={onClick}>{icon}</Button>
      </TooltipTrigger><TooltipContent side="bottom">{label}</TooltipContent></Tooltip>;
    const start = () => setAction({ type: "start", thread: parent });
    function row(thread: Thread) {
      const { sessionId: id, title } = thread;
      const leave = async (update: (id: string) => Promise<void>) => {
        await update(id);
        if (thread.archived || thread.parentSessionId !== sessionId) closeTab(sessionId, id);
      };
      const pulls = pullsFor(thread);
      const code = team.code(thread);
      const count = team.queued.get(id)?.length;
      return <div key={id} className="managed-row group/managed relative flex items-center rounded-md transition-colors duration-100 hover:bg-foreground/5 focus-within:bg-foreground/5">
        <Tooltip>
          <TooltipTrigger asChild>
            <button className={`flex min-w-0 flex-1 flex-col justify-center gap-0.5 rounded-md px-2 text-left ${compact ? "h-8" : "h-11"}`}
              onClick={() => select(sessionId, thread)}>
              <span className="flex h-5 w-full items-center gap-2">
                <OwnerAvatar />
                <span className="managed-title thread-fade min-w-0 flex-1 text-ui leading-5">{title}</span>
                <span className="w-14 shrink-0 text-right text-xs group-hover/managed:hidden group-focus-within/managed:hidden">
                  {team.busy(thread) ? <ThreadActivity sessionId={id} label="Working" /> : <RowAge iso={thread.modified} />}
                </span>
              </span>
              {!compact && <span className="thread-fade flex h-4 w-full items-center gap-1.5 pl-6 text-xs leading-4">
                {code && <span className="shrink-0 tabular-nums">{code}</span>}
                {pulls.length > 0 && <PullNumber pr={pulls[0]} extra={pulls.length - 1} />}
                <ManagedModel thread={thread} />
                {thread.issues[0]?.identifier}
                {!!count && <span>{count} queued</span>}
              </span>}
            </button>
          </TooltipTrigger>
          <TooltipContent side="left" align="start" sideOffset={8} collisionPadding={6}
            className="max-w-none rounded-2xl border-0 bg-transparent p-0 shadow-none">
            <SessionPreview sessionId={id} />
          </TooltipContent>
        </Tooltip>
        {!team.replaying.has(thread) && <div role="group" aria-label={title} className="hidden shrink-0 items-center pr-2 group-hover/managed:flex group-focus-within/managed:flex [&_svg]:size-4! [&_svg]:stroke-[1.75]">
          {iconButton("Open as its own thread", <ArrowUpRight />, () => onOpen(id))}
          {iconButton("Message thread", <Send className="-translate-x-px translate-y-px" />, () => setAction({ type: "message", thread }))}
          {thread.status === "in_progress" && iconButton("Stop " + title, <Square />, () => team.stop(id))}
          {iconButton("Remove from Atom", <UserRoundX />, () => leave(onDetach))}
          {iconButton("Archive thread", <FolderMinus />, () => leave(onArchive), team.busy(thread))}
        </div>}
      </div>;
    }
    return <>
      {current && (!current.archived || team.reports.includes(current)) ? <>
        <div className="relative min-h-0 flex-1">{transcript(current.sessionId)}</div>
        {!current.archived && !team.replaying.has(current) && <ManagedComposer key={current.sessionId} thread={current} />}
      </> : <div className="managed-list flex min-h-0 flex-1 flex-col px-2">
        <div className="flex min-h-11 flex-wrap items-center gap-1 py-1">
          <div className="mr-auto flex flex-wrap gap-1">
            {[{ name: "All", items: matches }, ...groups].map(({ name, items }) =>
              <Button key={name} size="sm" variant="ghost" aria-pressed={selected === name} onClick={() => setFilter(name)}
                className="h-7 gap-1 rounded-lg px-2 text-xs text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground">
                {name}<span className="opacity-60">{items.length}</span>
              </Button>)}
          </div>
          {iconButton("Search threads", <Search />, () => setQuery(query === undefined ? "" : undefined))}
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="icon-xs" variant="ghost" aria-label="Filter by project"
              className={project ? "bg-muted" : "text-muted-foreground"}><ListFilter /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => setProject("")}>All projects{!project && <Check className="ml-auto" />}</DropdownMenuItem>
              {team.projects.map(p => <DropdownMenuItem key={p.path} onSelect={() => setProject(p.path)}>
                {p.name}{project === p.path && <Check className="ml-auto" />}</DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
          {iconButton(compact ? "Show details" : "Compact rows", <SlidersHorizontal />, () => setCompact(!compact))}
          {iconButton("Start thread", <Plus />, start)}
        </div>
        {query !== undefined && <Input autoFocus className="mb-2 h-8 rounded-full" value={query} placeholder="Search threads…"
          onKeyDown={e => { if (e.key === "Escape") setQuery(undefined); }} onChange={e => setQuery(e.target.value)} />}
        <div className="min-h-0 overflow-auto">
          {groups.filter(g => selected === "All" || g.name === selected).map(({ name, items }) =>
            <section key={name} className="mb-2 flex flex-col gap-0.5">
              <button aria-expanded={!folded.includes(name)} onClick={() => setFolded(folded.includes(name)
                ? folded.filter(f => f !== name) : [...folded, name])}
                className="flex h-8 w-full items-center gap-2 rounded-full bg-foreground/4 px-2 text-left text-ui">
                <ChevronRight className={folded.includes(name) ? "size-3" : "size-3 rotate-90"} />
                {name}<span className="text-muted-foreground">{items.length}</span>
              </button>
              {!folded.includes(name) && items.map(row)}
            </section>)}
          {!matches.length && <div className="mt-10 text-center text-ui text-muted-foreground">
            {children.length ? "No matching threads" : <Button variant="outline" size="sm" onClick={start}><Plus />Start a thread</Button>}
          </div>}
        </div>
      </div>}
      {action && <ActionDialog action={action} source={parent} close={() => setAction(undefined)} />}
    </>;
  }

  function Machine({ sessionId, display }: Selection & { display?: "icon" | "summary" }) {
    const t = useThread(sessionId);
    const { name, icon: Icon } = team.machine(sessionId);
    const moving = team.moving.has(sessionId);
    if (display === "summary") return <>
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{moving ? "Moving…" : name}</span>
    </>;
    if (display === "icon") return <Icon aria-label={name} className="size-3 shrink-0 text-muted-foreground/55" strokeWidth={1.75} />;
    if (!t) return null;
    return <ComposerMachine team={team} thread={t} />;
  }

  function HomeRow({ kind, session, status, asking, pr, onClick }: PreviewHomeRowProps) {
    const { sessionId, projectPath, modified } = session;
    const project = projectOf(team.projects, projectPath);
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
          harness={session.harness} server={serverOfPath(session.cwd)} machine={team.machine(sessionId).name}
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

  return { SessionPreview, Badge, ThreadPanel, threadDock, Machine, HomeRow };
}
