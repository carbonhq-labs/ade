import { withHiddenAsks } from "@/lib/crew";
import { buildTranscript, type PendingAsk } from "@/lib/transcript";
import type { AgentEvent, SessionIndexItem } from "@/types/events";

/// One open card from a session an Atom started, drawn in the Atom's chat.
export type ChildAsk = {
  sessionId: string;
  /// The task's title, which names where the card comes from.
  title: string;
  ask: PendingAsk;
};

type LiveAsks = Readonly<Record<string, readonly { requestId: string }[] | undefined>>;

/// The sessions whose cards an Atom draws: the ones it started itself, not
/// archived, holding an ask that is still open.
///
/// Direct children only. A session the task started carries the task as its
/// parent, so its cards stay with the task and never reach the Atom.
export function atomAskSessions(
  atomSessionId: string,
  items: readonly SessionIndexItem[],
  live: LiveAsks,
): string[] {
  return items
    .filter((item) =>
      item.parentSessionId === atomSessionId
      && item.sessionId !== atomSessionId
      && !item.archived
      && (live[item.sessionId]?.length ?? 0) > 0)
    .map((item) => item.sessionId);
}

/// The cards one session holds open, read the way its own transcript reads
/// them and narrowed to the live set.
///
/// The narrowing is what retires a card when the task ends first: the log keeps
/// an ask its dead child never answered, while the live set drops it on exit.
export function openAsks(events: readonly AgentEvent[], live: readonly { requestId: string }[] | undefined): PendingAsk[] {
  if (!live?.length) return [];
  const ids = new Set(live.map((ask) => ask.requestId));
  return buildTranscript([...events], true).pendingAsks.filter((ask) => ids.has(ask.requestId));
}

/// Every card an Atom's chat draws for the sessions it started, in index
/// order. A child whose log has not loaded yet contributes nothing until it has.
export function atomChildAsks(
  atomSessionId: string,
  items: readonly SessionIndexItem[],
  live: LiveAsks,
  eventsOf: (sessionId: string) => readonly AgentEvent[] | undefined,
): ChildAsk[] {
  return atomAskSessions(atomSessionId, items, live).flatMap((sessionId) => {
    const events = eventsOf(sessionId);
    if (!events) return [];
    const title = items.find((item) => item.sessionId === sessionId)?.title || "Untitled task";
    return openAsks(events, live[sessionId]).map((ask) => ({ sessionId, title, ask }));
  });
}

/// Keeps the previous list while it holds the same cards, so a memoized chat
/// does not re-render on every event from every session.
export function sameChildAsks(a: readonly ChildAsk[], b: readonly ChildAsk[]) {
  return a.length === b.length && a.every((x, i) =>
    x.sessionId === b[i].sessionId && x.title === b[i].title && x.ask.requestId === b[i].ask.requestId);
}

/// The sessions still waiting on something the Atom's chat draws no card for:
/// a secret request, a live ask whose card is not drawn (its log not loaded
/// yet), or a hidden session below asking — which lights its visible parent,
/// as the sidebar does. The "Waiting on you" strip lists a task only when it
/// is in here, so a task whose every ask is drawn inline is not listed twice,
/// and one with an inline card *and* a hidden descendant asking still is.
export function uncoveredAsks(
  items: SessionIndexItem[],
  live: LiveAsks,
  secrets: ReadonlySet<string>,
  cards: readonly ChildAsk[],
): Set<string> {
  const drawn = new Set(cards.map((card) => `${card.sessionId}\n${card.ask.requestId}`));
  const waiting = new Set(secrets);
  for (const [sessionId, asks] of Object.entries(live)) {
    if (asks?.some((ask) => !drawn.has(`${sessionId}\n${ask.requestId}`))) waiting.add(sessionId);
  }
  return withHiddenAsks(items, waiting);
}

/// The strip's rows: the tasks `uncoveredAsks` names, so a task whose every
/// wait is already a card in the Atom's chat is left out. No set means no chat
/// draws cards for this Atom, and every waiting task is listed.
export function stripTasks<T extends { item: { sessionId: string }; waiting: boolean }>(
  tasks: readonly T[],
  uncovered: ReadonlySet<string> | undefined,
): T[] {
  return tasks.filter((task) => (uncovered ? uncovered.has(task.item.sessionId) : task.waiting));
}
