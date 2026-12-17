import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType, type KeyboardEvent } from "react";
import { ArrowDown, Check, ChevronUp, CornerDownLeft, GitPullRequest, Square, X } from "lucide-react";
import { Popover } from "radix-ui";
import { PreviewNavigation, type PreviewThreadActionsProps } from "@/components/WorkspacePreview";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { channel } from "@/lib/channel";
import { useSessionDerived } from "@/lib/sessionStore";
import { basename, relativeTime } from "@/lib/format";
import { useDraft } from "@/hooks/useDraft";
import { mergeAnswer, type Details, type MergeDecision, type PullPreview } from "./pullPreview";
import type { ThreadMessageProps } from "./ThreadMessage";
import type { Team } from "./threadTeam";
import { decisionTurnKey } from "./threadChats";
import { DecisionButton } from "@/components/workspace/Decisions";
import { ThreadActivity } from "@/components/workspace/ThreadActivity";

const answers = new Map<string, (text: string) => boolean>();
const changed = channel<void>();
export const question = { subscribe: changed.subscribe, answerFor: (id: string) => answers.get(id) };

const openDecision = channel<{ sessionId: string; turnKey: string; trigger: HTMLButtonElement }>();

function useDecision(team: Team, pulls: PullPreview, sessionId: string) {
  useSyncExternalStore(team.subscribe, team.version);
  const waiting = pulls.waiting(sessionId);
  const turnKey = useSessionDerived(sessionId, events => waiting && decisionTurnKey(events, waiting.pr.number));
  const data = turnKey && waiting && !team.busy(waiting.thread) ? waiting : undefined;
  return { data, turnKey };
}

export function DecisionTrigger({ sessionId, turnKey, className, children }: {
  sessionId: string; turnKey: string; className: string; children: string;
}) {
  return <DecisionButton className={className} aria-haspopup="dialog"
    onClick={event => openDecision.emit({ sessionId, turnKey, trigger: event.currentTarget })}>
    {children}
  </DecisionButton>;
}

export function InlineDecision({ team, pulls, sessionId, turnKey }: {
  team: Team; pulls: PullPreview; sessionId: string; turnKey: string;
}) {
  const { data, turnKey: pendingTurn } = useDecision(team, pulls, sessionId);
  if (data && pendingTurn === turnKey && !data.state.decision) {
    return <DecisionTrigger className="thread-question" {...{ sessionId, turnKey }}>
      {"Decide when to merge " + basename(data.thread.projectPath) + "#" + data.pr.number}
    </DecisionTrigger>;
  }
  const history = pulls.history(sessionId, turnKey);
  if (!history) return null;
  return <span className="thread-question">
    Decide when to merge {history.name}
    {history.decision === "Dismissed" ? <X size={12} /> : <Check size={12} />}
    <span className="sr-only">{history.decision}</span>
  </span>;
}

const threadChoices = [
  ["Review first", "Have an independent reviewer check the final commit, fix confirmed issues and merge after review and CI pass."],
  ["Merge after CI", "Merge the tested commit once GitHub checks pass, without another review."],
  ["Hold", "Leave the pull request open and unmerged."],
] as const;

const readyChoices = [
  ["Review first", "Check the repo layout against the apps directory and merge if the review passes."],
  ["Merge now", "Merge the documentation change into main without another review."],
  threadChoices[2],
] as const;

function Decision({ sessionId, data, name, selection, setSelection, answer, onPull, restoreFocus }: {
  sessionId: string; restoreFocus: () => boolean;
  selection?: number; setSelection: (index: number) => void;
  data: Details; name: string; answer: (choice: MergeDecision) => void; onPull: () => void;
}) {
  const ready = data.pr.checksState === "CLEAR";
  const choices = ready ? readyChoices : threadChoices;
  const formId = "answer-" + sessionId;
  const [draft] = useDraft(sessionId);
  const typed = !!draft.trim();
  const [asked] = useState(() => relativeTime(data.thread.modified));
  function keyDown(event: KeyboardEvent) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
    if (/^[123]$/.test(event.key)) setSelection(Number(event.key) - 1);
    else if (event.key === "Enter" && !(event.target as HTMLElement).closest("button")) {
      if (typed) (document.getElementById(formId) as HTMLFormElement | null)?.requestSubmit();
      else if (selection != null) answer(choices[selection][0]);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }
  return <Popover.Content aria-label="Needs you" side="top" align="center" sideOffset={-29}
    collisionPadding={10} className="thread-decision scrollbar-overlay" tabIndex={-1}
    onInteractOutside={event => {
      if (event.target instanceof Element && event.target.closest("form")?.id === formId) event.preventDefault();
    }}
    onCloseAutoFocus={event => { if (restoreFocus()) event.preventDefault(); }}
    onOpenAutoFocus={event => {
      event.preventDefault();
      (event.target as HTMLElement).focus();
    }}
    onKeyDown={keyDown}>
    <div className="flex items-center justify-between text-xs text-muted-foreground">
      Needs you
      <Popover.Close aria-label="Minimize question" className="-m-1 grid size-6 place-items-center rounded-full hover:bg-foreground/10">
        <X size={12} />
      </Popover.Close>
    </div>
    <div className="mt-2.5 text-sm font-medium">Decide when to merge{" "}
      <button className="thread-reference" onClick={onPull}><GitPullRequest size={12} className="text-accent-command" /><span>{name}</span></button>
    </div>
    <div className="text-xs text-muted-foreground">{asked === "now" ? "Just now" : asked + " ago"}</div>
    {ready ? <p className="mt-3">This PR updates the repo layout in <code>CLAUDE.md</code> to include <code>apps/cli</code> and <code>apps/cloud</code>. Should I review the change before merging?</p> : <>
      <p className="mt-3">Sam could view the shared preview and reply. Revoking the invitation blocked the same link. The desktop build is still running. Should an independent reviewer check the sharing rules before I merge?</p>
      <p className="mt-2.5">Merging leaves production off.</p>
    </>}
    <fieldset disabled={typed} className="-mx-2 mt-3 space-y-0.5 disabled:opacity-50" aria-label="Merge decision">
      {choices.map(([title, description], index) =>
        <label key={title} className="thread-choice">
          <input type="radio" name="decision" className="sr-only" checked={!typed && selection === index} onChange={() => setSelection(index)} />
          <span aria-hidden>{index + 1}</span>
          <span>{title}{index === 0 && <span className="ml-2 text-xs text-muted-foreground">Recommended</span>}
            <span className="mt-0.5 block text-xs text-muted-foreground">{description}</span>
          </span>
        </label>)}
    </fieldset>
    <div className="mt-3 flex justify-between text-xs">
      <button className="h-6 rounded-full border px-2 hover:bg-foreground/5" onClick={() => answer("Dismissed")}>Dismiss</button>
      <button className="flex h-6 items-center gap-1.5 rounded-full bg-[#415ff5] px-2 font-medium text-white shadow-sm enabled:hover:brightness-110 disabled:cursor-default disabled:opacity-70"
        type={typed ? "submit" : "button"} form={typed ? formId : undefined}
        disabled={!typed && selection == null} onClick={() => !typed && selection != null && answer(choices[selection][0])}>
        Send answer <kbd className="grid h-4 w-5 place-items-center rounded-sm bg-white/15"><CornerDownLeft size={11} /></kbd>
      </button>
    </div>
  </Popover.Content>;
}

export function useDecisionCard(pulls: PullPreview, sessionId: string, data?: Details, turnKey?: string) {
  const open = useContext(PreviewNavigation);
  const [selection, setSelection] = useState<number>();
  const [expanded, setExpanded] = useState(false);
  const inlineTrigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => openDecision.subscribe(request => {
    if (request.sessionId !== sessionId || request.turnKey !== turnKey) return;
    inlineTrigger.current = request.trigger;
    setExpanded(true);
  }), [sessionId, turnKey]);
  function restoreFocus() {
    const button = inlineTrigger.current;
    inlineTrigger.current = null;
    if (!button?.isConnected || document.activeElement !== document.body) return false;
    button.focus({ preventScroll: true });
    return true;
  }
  const pending = !!data && !data.state.decision;
  const ready = data?.pr.checksState === "CLEAR";
  useEffect(() => {
    if (!pending) {
      setExpanded(false);
      setSelection(undefined);
    }
  }, [pending]);
  useLayoutEffect(() => {
    if (!expanded || !pending || !data) return;
    answers.set(sessionId, text => answer(mergeAnswer(text, ready), text));
    changed.emit();
    return () => {
      answers.delete(sessionId);
      changed.emit();
    };
  }, [expanded, pending, sessionId, turnKey, ready]);
  const name = data && basename(data.thread.projectPath) + "#" + data.pr.number;
  function showPull() {
    if (!data) return;
    setExpanded(false);
    pulls.reveal(data);
    open(data.thread.sessionId, "pr");
  }
  function answer(value: MergeDecision, reply?: string) {
    if (!data || !pulls.decide(data, value, turnKey, reply)) return false;
    setExpanded(false);
    setSelection(undefined);
    return true;
  }
  const card = pending && data && name && <Popover.Portal>
    <Decision {...{ sessionId, data, name, selection, setSelection, answer, restoreFocus }} onPull={showPull} />
  </Popover.Portal>;
  return { root: { open: expanded && pending, onOpenChange: setExpanded }, card, name, pending, showPull };
}

export function threadActions(team: Team, pulls: PullPreview) {
  return function ThreadActions({ sessionId, busy, agents, onAgent, onLatest }: PreviewThreadActionsProps) {
    const { data, turnKey } = useDecision(team, pulls, sessionId);
    const { root, card, pending, name, showPull } = useDecisionCard(pulls, sessionId, data, turnKey);
    const active = [...agents.values()].filter(agent => !agent.done);
    const count = active.length + Number(busy);
    if (!data && !count && !onLatest) return null;
    return <Popover.Root {...root}>
      <Popover.Anchor asChild>
        <div className="thread-action-bar">
          {onLatest && <button className="thread-chip shrink-0" onClick={onLatest}><ArrowDown size={13} /> Scroll to end</button>}
          {pending && <Popover.Trigger className="thread-chip thread-ask">
            <span className="shrink-0 rounded-full bg-[#415ff5] px-1.5 text-[10px] leading-[14px] text-white">1</span>
            <span className="truncate">Decide when to merge {name}</span>
          </Popover.Trigger>}
          {data ? <button className="thread-chip" onClick={showPull}>
            <span className="truncate">Waiting on checks for #{data.pr.number}</span>
            <ChevronUp className="ml-1 size-3 shrink-0" />
          </button> : count > 0 && <DropdownMenu>
            <DropdownMenuTrigger className="thread-chip">
              <ThreadActivity state="background" />
              <span className="truncate">{count} running</span>
              <ChevronUp className="ml-1 size-3 shrink-0" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" side="top" sideOffset={6} className="max-h-72 w-72 overflow-auto rounded-2xl p-1">
              {busy && <DropdownMenuLabel className="flex items-center gap-2 px-2.5 py-2">
                <ThreadActivity sessionId={sessionId} /><span className="truncate">{team.byId(sessionId)?.title}</span>
              </DropdownMenuLabel>}
              {active.map(agent => <DropdownMenuItem key={agent.id} className="rounded-xl px-2.5 py-2" onSelect={() => onAgent(agent.id)}>
                <ThreadActivity state="background" /><span className="truncate">{agent.description ?? agent.label ?? "Subagent"}</span>
              </DropdownMenuItem>)}
              {busy && <DropdownMenuItem className="rounded-xl px-2.5" onSelect={() => team.stop(sessionId)}>
                <Square /> Stop working
              </DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>}
        </div>
      </Popover.Anchor>
      {card}
    </Popover.Root>;
  };
}

export function DecisionHistory({ team, pulls, sessionId, turnKey, Message }: {
  team: Team; pulls: PullPreview; sessionId: string; turnKey: string; Message: ComponentType<ThreadMessageProps>;
}) {
  const history = useSyncExternalStore(team.subscribe, () => pulls.history(sessionId, turnKey));
  if (!history) return null;
  const { decision, name, reply, updates } = history;
  return <>
    {reply && <div className="user-bubble max-w-[85%] self-end rounded-lg bg-foreground/10 px-3 py-2 whitespace-pre-wrap wrap-anywhere">{reply}</div>}
    <details className="text-muted-foreground">
      <summary className="w-fit cursor-pointer list-none hover:text-foreground">{decision === "Dismissed" ? "Dismissed 1 ask" : "Answered 1 ask"}</summary>
      <div className="mt-2 flex w-fit items-center gap-1.5 rounded-lg bg-foreground/5 px-2.5 py-1.5">
        Decide when to merge {name} · {decision}{decision !== "Dismissed" && <Check size={12} />}
      </div>
    </details>
    {updates.map(({ summary, text, ts }, i) => <div className="contents" key={i}>
      {summary && <div className="text-muted-foreground">{summary}</div>}
      <Message text={text} ts={ts} />
    </div>)}
  </>;
}
