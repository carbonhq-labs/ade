import { Popover } from "radix-ui";
import { useContext, useState, type ComponentProps, type ReactNode } from "react";
import { ArrowDown, ChevronRight, ChevronUp, Square, X } from "lucide-react";
import { PreviewNavigation, type PreviewThreadActionsProps } from "../WorkspacePreview";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { ScrollingTitle } from "../sidebar/SessionHover";
import { ThreadActivity } from "./ThreadActivity";
import { WorkspaceData } from "./data";
import { sessionBranch } from "@/lib/pr";
import type { PendingAsk } from "@/lib/transcript";
import "./atom-conversation.css";

export function decisionLabel(ask: PendingAsk) {
  return ask.type === "questions_asked" ? ask.questions[0]?.question || "Answer questions"
    : ask.description || ask.title || ask.displayName || ask.toolName;
}

export function DecisionButton({ children, ...props }: ComponentProps<"button"> & { children: string }) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  return <button type="button" {...props}
    onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
    onFocus={event => setFocused(event.currentTarget.matches(":focus-visible"))} onBlur={() => setFocused(false)}>
    <ScrollingTitle title={children} hovered={hovered || focused} reserve={0} fadeOverflow className="flex-auto text-chat leading-normal"/>
    <ChevronRight size={13} className="shrink-0"/>
  </button>;
}

export function ConversationActions({ sessionId, agents, busy, onAgent, onLatest, requests, reveal, onStop, children, minimize }: PreviewThreadActionsProps & {
  requests: { key: string; ask: PendingAsk }[];
  reveal: (key: string) => void;
  onStop?: () => void;
  children?: ReactNode;
  minimize: () => void;
}) {
  const data = useContext(WorkspaceData);
  const open = useContext(PreviewNavigation);
  const item = data?.items.find(t => t.sessionId === sessionId);
  const pr = item && data?.prFor(item.projectPath, sessionBranch(item));
  const running = [...agents.values()].filter(a => !a.done);
  const threads = data?.atoms.some(atom => atom.sessionId === sessionId)
    ? data.items.filter(t => t.parentSessionId === sessionId && !t.archived &&
        (data.status[t.sessionId] ?? t.status) === "in_progress")
    : [];
  const working = busy && !requests.length;
  const count = running.length + threads.length + Number(working);
  if (!count && !requests.length && !onLatest && pr?.checksState !== "RUNNING") return null;
  const [first] = requests;
  const label = first && <>
    <span className="grid size-4 shrink-0 place-items-center rounded-full bg-primary text-xs text-primary-foreground">{requests.length}</span>
    <span className="truncate">{decisionLabel(first.ask)}</span>
  </>;
  return <Popover.Root open={!!children} onOpenChange={open => { if (!open) minimize(); }}>
    <Popover.Anchor asChild>
      <div className="thread-action-bar">
        {onLatest && <button className="thread-chip shrink-0" onClick={onLatest}><ArrowDown size={13}/>Scroll to end</button>}
        {requests.length > 1 ? <DropdownMenu modal={false}>
          <DropdownMenuTrigger className="thread-chip thread-ask">{label}<ChevronUp size={12}/></DropdownMenuTrigger>
          <DropdownMenuContent side="top" className="max-h-72 w-72 overflow-auto rounded-2xl">
            {requests.map(({key, ask}) => <DropdownMenuItem key={key} onSelect={() => reveal(key)}>
              <span className="truncate">{decisionLabel(ask)}</span>
            </DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu> : first && <button className="thread-chip thread-ask" onClick={() => reveal(first.key)}>{label}</button>}
        {pr?.state === "OPEN" && pr.checksState === "RUNNING" &&
          <button className="thread-chip" onClick={() => open(sessionId, "pr")}>
            <span className="truncate">Waiting on checks for #{pr.number}</span>
          </button>}
        {count > 0 && <DropdownMenu modal={false}>
          <DropdownMenuTrigger className="thread-chip">
            <ThreadActivity state="background"/><span className="truncate">{count} running</span><ChevronUp className="size-3 shrink-0"/>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" sideOffset={6} className="max-h-72 w-72 overflow-auto rounded-2xl p-1">
            {working && <DropdownMenuLabel className="flex items-center gap-2 px-2.5 py-2">
              <ThreadActivity sessionId={sessionId}/><span className="truncate">{item?.title || "Current thread"}</span>
            </DropdownMenuLabel>}
            {threads.map(thread => <DropdownMenuItem key={thread.sessionId} className="rounded-xl px-2.5 py-2" onSelect={() => open(thread.sessionId)}>
              <ThreadActivity sessionId={thread.sessionId}/><span className="truncate">{thread.title || thread.branch || "Thread"}</span>
            </DropdownMenuItem>)}
            {running.map(a => <DropdownMenuItem key={a.id} className="rounded-xl px-2.5 py-2" onSelect={() => onAgent(a.id)}>
              <ThreadActivity state="background"/><span className="truncate">{a.description || a.label || a.status || "Subagent"}</span>
            </DropdownMenuItem>)}
            {working && onStop && <DropdownMenuItem onSelect={onStop}><Square/>Stop working</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>}
      </div>
    </Popover.Anchor>
    <Popover.Portal>
      <Popover.Content side="top" sideOffset={-29} collisionPadding={10} aria-label="Needs you"
        className="thread-decision workspace-decision scrollbar-overlay"
        onInteractOutside={event => {
          if (event.target instanceof Element && event.target.closest("form")?.id === "answer-" + sessionId) event.preventDefault();
        }}>
        <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
          Needs you
          <Popover.Close aria-label="Minimize question" className="grid size-6 place-items-center hover:bg-foreground/10"><X size={12}/></Popover.Close>
        </div>
        {children}
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}
