import { useSyncExternalStore } from "react";

/// Asks with an answer already on its way, keyed by session and request.
///
/// One ask can be drawn in two places — the task session's own transcript and
/// the chat of the Atom that started it — and each card's own "sent" state
/// knows nothing of the other's. This set is what both read, so the second copy
/// stops taking clicks the moment the first is answered, before the decision
/// event that retires both has come back.
///
/// Module-level for `earlyEvents`'s reason: the cards sit in separate trees,
/// and the answer path runs outside any of them. Never pruned on the decision:
/// the task's copy lingers a beat after it (`CARD_EXIT_MS`), and a dropped
/// claim would re-enable its buttons for that beat. Request ids are minted
/// per ask, so a kept one can never shadow a new question.
const claimed = new Set<string>();
const listeners = new Set<() => void>();

const keyOf = (sessionId: string, requestId: string) => `${sessionId}\n${requestId}`;

const changed = () => listeners.forEach((listener) => listener());

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/// Whether an answer to this ask has been sent from any copy of its card.
export const askClaimed = (sessionId: string, requestId: string) =>
  claimed.has(keyOf(sessionId, requestId));

/// `askClaimed` as a React subscription, for a card to grey out when its other
/// copy is answered.
export function useAskClaimed(sessionId: string, requestId: string) {
  return useSyncExternalStore(subscribe, () => askClaimed(sessionId, requestId));
}

/// Every way `respond_permission` and `answer_questions` say the ask is no
/// longer open: another answer took the pending entry, or the child that asked
/// is gone. Each is an `anyhow` message, which `Fail` serializes as its text,
/// so the text is all the frontend has. Every path here takes the entry before
/// it writes, so a retry could only ever answer "no pending" — nothing is lost
/// by closing the card. Errors that leave the ask open (an unknown option, a
/// steer Codex refused, a dropped server connection) are left out on purpose:
/// those must show and let the reader try again.
const CLOSED: RegExp[] = [
  // session.rs `live`: the slot holds no child.
  /^no running session /,
  // session.rs `Session::respond_permission` / `answer_questions` and
  // pi/desk.rs `compose`: an earlier answer took the entry.
  /^no pending permission request /,
  // codex/questions.rs `respond`.
  /^no pending Codex question /,
  // codex/questions.rs `submit_async`: the entry went, or the session was deleted.
  /^This question was dismissed\.$/,
  /^session no longer exists$/,
  // pi/desk.rs `compose` and session.rs `answer_questions`: the desk closed
  // during teardown, before it was unregistered.
  /^that pi session is no longer running$/,
  // pi/rpc.rs `PiClient::send`, after the desk took the entry.
  /^pi's stdin is closed$/,
  /^pi's stdin writer has stopped$/,
  // codex/rpc.rs `RpcClient::send`, shared by Codex, fx, grok and ACP agents.
  /^the agent connection is closed$/,
  /^the agent's input pipe is closed$/,
  // session.rs `write_line` to Claude Code's stdin once the child has exited.
  /^Broken pipe \(os error 32\)$/,
];

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : typeof error === "string" ? error : String(error);

/// Whether an answer failed only because its ask had already closed.
export const askClosed = (error: unknown) => {
  const message = messageOf(error);
  return CLOSED.some((pattern) => pattern.test(message));
};

/// What became of an answer: delivered, dropped as a second answer to an ask
/// already answered here, or refused because the ask had already closed.
export type AnswerOutcome = "sent" | "duplicate" | "closed";

/// Sends one answer per ask, whichever copy of the card it came from.
///
/// The claim is taken before the send, so a click on the other copy during the
/// round trip finds it and sends nothing. A real failure gives the claim back,
/// so the reader can try again; a closed ask keeps it, since there is nothing
/// left to answer.
export async function answerOnce(
  sessionId: string,
  requestId: string,
  send: () => Promise<unknown>,
): Promise<AnswerOutcome> {
  const key = keyOf(sessionId, requestId);
  if (claimed.has(key)) return "duplicate";
  claimed.add(key);
  changed();
  try {
    await send();
    return "sent";
  } catch (error) {
    if (askClosed(error)) return "closed";
    claimed.delete(key);
    changed();
    throw error;
  }
}

/// An answer from a card, as its handler sends it: true when the card has
/// nothing left to do (sent, already answered, or closed), false after a real
/// failure, which `onError` shows and the card re-enables on for a retry.
export async function deliverAnswer(
  sessionId: string,
  requestId: string,
  send: () => Promise<unknown>,
  onError: (error: unknown) => void,
): Promise<boolean> {
  try {
    await answerOnce(sessionId, requestId, send);
    return true;
  } catch (error) {
    onError(error);
    return false;
  }
}
