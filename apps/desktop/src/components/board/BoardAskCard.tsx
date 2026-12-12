import PermissionRequest from "@/components/chat/PermissionRequest";
import QuestionRequest from "@/components/chat/QuestionRequest";
import SecretRequest from "@/components/chat/SecretRequest";
import { secretView } from "@/components/chat/SecretRequests";
import { useEffect } from "react";

import { useAskClaimed } from "@/lib/askClaims";
import { answerBoardAsk, saveBoardPlan } from "@/lib/board/asks";
import type { BoardAsk } from "@/lib/board/types";
import { denySecret, submitSecret, useSecretRequests } from "@/lib/secrets";
import { toolArgument } from "@/lib/tools";
import type { PermissionOption, Question } from "@/types/events";
import type { JsonValue } from "@/types/serde_json/JsonValue";

/// An Atom's ask drawn in its Board channel, with the controls the session's
/// own card has (#367). Secrets use Carbon's secret card, so a value never
/// becomes a message.
export function BoardAskCard({ postId, ask, onOpenSession, onOpenPlan, onError }: {
  postId: string;
  ask: BoardAsk;
  onOpenSession?: (sessionId: string) => void;
  /// Opens the asking session's Plan view, where the plan stays after approval.
  onOpenPlan?: (sessionId: string) => void;
  onError: (error: unknown) => void;
}) {
  const claimed = useAskClaimed(ask.sessionId, ask.requestId);
  useEffect(() => void saveBoardPlan(ask), [ask]);
  const answer = (body: Record<string, unknown>) => answerBoardAsk(postId, ask, body, onError);
  const answered = claimed || ask.status.state === "answering";
  const from = ask.task
    ? <p className="text-ui text-muted-foreground">From{" "}
      {onOpenSession
        ? <button type="button" className="font-medium text-foreground underline-offset-2 hover:underline" onClick={() => onOpenSession(ask.sessionId)}>{ask.task}</button>
        : <span className="font-medium text-foreground">{ask.task}</span>}
    </p>
    : null;
  const body = ask.ask;
  if (ask.kind === "secret") return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">{from}<BoardSecret ask={ask} /></div>;
  if (ask.kind === "question") {
    return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">{from}<QuestionRequest
      requestId={`board-${postId}`}
      questions={(body.questions ?? []) as Question[]}
      autoFocus={false}
      answered={answered}
      onAnswer={(answers) => answer({ answers })}
    /></div>;
  }
  const plan = ask.kind === "plan" ? String((body.input as { plan?: unknown } | undefined)?.plan ?? "") : null;
  const description = plan ?? String(body.description ?? body.title ?? body.displayName ?? body.toolName ?? "A tool call");
  return <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5">{from}<PermissionRequest
    description={description}
    argument={plan === null ? toolArgument(body.input as JsonValue) : null}
    options={(body.options ?? []) as PermissionOption[]}
    onViewPlan={plan !== null && onOpenPlan ? () => onOpenPlan(ask.sessionId) : undefined}
    answered={answered}
    onRespond={(optionId) => answer({ optionId })}
  /></div>;
}

/// The session's own secret card, read from Carbon's hand-off. The values go
/// to `answer_secret_request` as they do in the task, never to Board.
function BoardSecret({ ask }: { ask: BoardAsk }) {
  const requests = useSecretRequests(ask.sessionId);
  const request = requests.find((r) => r.id === ask.requestId);
  if (!request) return null;
  return <SecretRequest
    request={secretView(request)}
    autoFocus={false}
    onSubmit={(values, { keepFile }) => submitSecret(request, values, keepFile)}
    onDeny={() => { void denySecret(request); }}
  />;
}
