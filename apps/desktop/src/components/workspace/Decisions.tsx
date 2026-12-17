import { useContext, useLayoutEffect } from "react";
import { ArrowDown, ChevronUp } from "lucide-react";
import { PreviewNavigation, type PreviewThreadActionsProps } from "../WorkspacePreview";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { ThreadActivity } from "./ThreadActivity";
import { WorkspaceData } from "./data";
import { sessionBranch } from "@/lib/pr";
import type { PendingAsk } from "@/lib/transcript";
import "./atom-conversation.css";

type Answer = (text: string) => Promise<boolean>;
const answers = new Map<string, Answer>();
const listeners = new Set<() => void>();
export const questions = {
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  },
  answerFor: (id: string) => answers.get(id),
};

export function useQuestionComposer(id: string | null, ask: PendingAsk | undefined,
  send: (id: string, request: string, answers: Record<string,string>) => void | Promise<boolean>, owner?: string) {
  useLayoutEffect(() => {
    if (!id || !owner || ask?.type !== "questions_asked" || ask.questions.length !== 1) return;
    const question = ask.questions[0];
    if (!question.freeText) return;
    const answer: Answer = async text => {
      if (answers.get(id) !== answer) return false;
      return (await send(owner, ask.requestId, { [question.question]: text })) !== false;
    };
    answers.set(id, answer);
    listeners.forEach(fn => fn());
    return () => {
      if (answers.get(id) === answer) {
        answers.delete(id);
        listeners.forEach(fn => fn());
      }
    };
  }, [id, ask, send, owner]);
}

export function decisionLabel(ask: PendingAsk) {
  return ask.type === "questions_asked" ? ask.questions[0]?.question || "Answer questions"
    : ask.description || ask.title || ask.displayName || ask.toolName;
}

export function ConversationActions({ sessionId, agents, onAgent, onLatest, ask, count, reveal }: PreviewThreadActionsProps & {
  ask?: PendingAsk; count: number; reveal: () => void;
}) {
  const data = useContext(WorkspaceData);
  const open = useContext(PreviewNavigation);
  const item = data?.items.find(t => t.sessionId === sessionId);
  const pr = item && data?.prFor(item.projectPath, sessionBranch(item));
  const running = [...agents.values()].filter(a => !a.done);
  return <div className="thread-action-bar">
    {onLatest && <button className="thread-chip" onClick={onLatest}><ArrowDown size={13}/>Scroll to end</button>}
    {ask && <button className="thread-chip thread-ask" onClick={reveal}>
      <span className="grid size-4 shrink-0 place-items-center rounded-full bg-primary text-xs text-primary-foreground">{count}</span>
      <span className="truncate">{decisionLabel(ask)}</span>
    </button>}
    {pr?.state === "OPEN" && pr.checksState === "RUNNING" &&
      <button className="thread-chip" onClick={() => open(sessionId, "pr")}>Waiting on checks for #{pr.number}</button>}
    {!!running.length && <DropdownMenu modal={false}>
      <DropdownMenuTrigger className="thread-chip"><ThreadActivity sessionId={sessionId}/>{running.length} running <ChevronUp size={12}/></DropdownMenuTrigger>
      <DropdownMenuContent side="top" className="max-w-xs">
        {running.map(a => <DropdownMenuItem key={a.id} onSelect={() => onAgent(a.id)}>
          <span className="truncate">{a.description || a.label || a.status || "Subagent"}</span>
        </DropdownMenuItem>)}
      </DropdownMenuContent>
    </DropdownMenu>}
  </div>;
}
