import { deliverAnswer } from "@/lib/askClaims";
import { planAsked, planOf, setPlan } from "@/lib/plan";
import { invoke, LOCAL } from "@/lib/transport";
import type { BoardAsk } from "./types";

/// What `board_answer_ask` says became of an answer.
export type BoardAnswered = { outcome: "sent" | "closed" | "pending" } | { outcome: "already"; how: string };

export const PENDING = "Another answer to this card is on its way. Try again if it doesn't land.";

/// Sends one answer to the Board card posted as `postId` (#367). It goes
/// through the same claim the session's own cards take, so the task's copy and
/// the Atom's copy grey out at once; the server's own claim keeps a reply on
/// Board from answering twice. Another answer still on its way means this one
/// sent nothing, so it fails and gives the claim back: if that answer fails
/// too, the card can be answered again.
export async function answerBoardAsk(
  postId: string,
  ask: BoardAsk,
  body: Record<string, unknown>,
  onError: (error: unknown) => void,
  call: (command: string, args: Record<string, unknown>) => Promise<BoardAnswered> = (command, args) => invoke<BoardAnswered>(command, args, LOCAL),
): Promise<boolean> {
  return deliverAnswer(ask.sessionId, ask.requestId, async () => {
    const answered = await call("board_answer_ask", { id: postId, ...body });
    if (answered.outcome === "pending") throw new Error(PENDING);
  }, onError);
}

/// Keeps a plan card's plan under the session that asked. The ask is the only
/// copy, so a plan approved from Board before any chat drew the card would
/// otherwise leave its task's Plan tab empty.
export function saveBoardPlan(ask: BoardAsk): string | null {
  if (ask.kind !== "plan") return null;
  const plan = planAsked(String(ask.ask.toolName ?? ""), ask.ask.input);
  setPlan(ask.sessionId, plan ?? "");
  return plan;
}

/// Fetches the plan `sessionId` last put up as a Board card, for a task opened
/// after its plan was approved from another Board client: no card ever drew in
/// Carbon to save it. A server without the command reads as no plan.
///
/// A fallback only: a plan the session's own card saved, before the lookup or
/// while it was out, is newer than anything Board holds, so it is kept.
export async function loadBoardPlan(
  sessionId: string,
  call: (command: string, args: Record<string, unknown>) => Promise<string | null> = (command, args) => invoke<string | null>(command, args, LOCAL),
): Promise<string | null> {
  const plan = await call("board_ask_plan", { sessionId }).catch(() => null);
  if (!plan || planOf(sessionId) !== null) return null;
  setPlan(sessionId, plan);
  return plan;
}
