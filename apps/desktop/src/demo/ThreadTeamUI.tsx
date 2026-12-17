import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ThreadList, iconButton } from "@/components/workspace/ThreadList";
import { SessionCard } from "@/components/workspace/SessionCard";
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowUpRight, ChevronRight, FolderMinus, Send, MessageCircle, MessagesSquare, Square, UserRoundX } from "lucide-react";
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
import { WorkspaceHomeRow } from "@/components/workspace/WorkspaceHomeRow";
import PrStateIcon from "@/components/PrStateIcon";
import { projectOf } from "@/lib/projectFolders";
import { serverOfPath } from "@/lib/transport";
import { models } from "./composerModels";
import AtomAvatar from "@/components/atoms/AtomAvatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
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

const sideInput = () => {};
export function threadTeamUI(team: Team, pullsFor: (thread: Thread) => ReturnType<typeof workspacePulls>) {
  function useThread(id: string) {
    useSyncExternalStore(team.subscribe, team.version);
    return team.byId(id);
  }

  function SessionPreview({ sessionId, jumpSlot }: Selection & { jumpSlot?: number }) {
    const thread = useThread(sessionId);
    useSessionDerived(sessionId, events => events.filter(e => e.payload.type === "subagent_started").length);
    if (!thread) return null;
    const atom = team.atomFor(sessionId);
    const project = team.projectFor(thread);
    const { id, name: machineName, icon: MachineIcon } = team.machine(sessionId);
    const pulls = pullsFor(thread);
    const agents = team.agentHistory(sessionId);
    const children = atom ? team.threads(sessionId).sort((a, b) => b.modified.localeCompare(a.modified)) : [];
    return <SessionCard thread={thread} atom={atom} project={project ?? undefined} jumpSlot={jumpSlot}
      code={team.code(thread)} model={<ManagedModel thread={thread} />}
      machine={{ icon: <MachineIcon className="size-3" />, name: id === "local" ? "Local" : machineName }}
      pulls={pulls.map(pr => ({ ...pr, avatarUrl: pullAuthor }))} agents={agents} busy={team.busy}>
      {children}
    </SessionCard>;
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
    if (!parent) return null;
    const active = openTabs.get(sessionId)?.active;
    const current = active && team.byId(active);
    const children = team.threads(sessionId);
    const start = () => setAction({ type: "start", thread: parent });
    return <>
      {current && (!current.archived || team.reports.includes(current)) ? <>
        <div className="relative min-h-0 flex-1">{transcript(current.sessionId)}</div>
        {!current.archived && !team.replaying.has(current) && <ManagedComposer key={current.sessionId} thread={current} />}
      </> : <ThreadList threads={children} projects={team.projects} busy={team.busy}
        stopped={t => team.status(t) === "Stopped"} locked={t => team.replaying.has(t)}
        searchText={t => [team.code(t), ...pullsFor(t).map(pr => `#${pr.number} ${pr.title}`)].join(" ")}
        select={thread => select(sessionId, thread)} start={start}
        preview={id => <SessionPreview sessionId={id} />}
        meta={thread => {
          const pulls = pullsFor(thread);
          const code = team.code(thread);
          const count = team.queued.get(thread.sessionId)?.length;
          return <>
            {code && <span className="shrink-0 tabular-nums">{code}</span>}
            {pulls.length > 0 && <PullNumber pr={pulls[0]} extra={pulls.length - 1} />}
            <ManagedModel thread={thread} />
            {thread.issues[0]?.identifier}
            {!!count && <span>{count} queued</span>}
          </>;
        }}
        actions={thread => {
          const { sessionId: id, title } = thread;
          const leave = async (update: (id: string) => Promise<void>) => {
            await update(id);
            if (thread.archived || thread.parentSessionId !== sessionId) closeTab(sessionId, id);
          };
          return <>
            {iconButton("Open as its own thread", <ArrowUpRight />, () => onOpen(id))}
            {iconButton("Message thread", <Send className="-translate-x-px translate-y-px" />, () => setAction({ type: "message", thread }))}
            {thread.status === "in_progress" && iconButton("Stop " + title, <Square />, () => team.stop(id))}
            {iconButton("Remove from Atom", <UserRoundX />, () => leave(onDetach))}
            {iconButton("Archive thread", <FolderMinus />, () => leave(onArchive), team.busy(thread))}
          </>;
        }} />}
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

  function HomeRow(props: PreviewHomeRowProps) {
    const { session } = props;
    return <WorkspaceHomeRow {...props} project={projectOf(team.projects, session.projectPath)}
      machine={team.machine(session.sessionId).name} machineIcon={<Machine sessionId={session.sessionId} display="icon" />} />;
  }

  return { SessionPreview, Badge, ThreadPanel, threadDock, Machine, HomeRow };
}
