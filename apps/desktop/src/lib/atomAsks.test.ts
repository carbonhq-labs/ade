import { describe, expect, it } from "vitest";

import { atomAskSessions, atomChildAsks, openAsks, sameChildAsks, stripTasks, uncoveredAsks } from "@/lib/atomAsks";
import type { AgentEvent, AgentEventPayload, SessionIndexItem } from "@/types/events";

const item = (sessionId: string, parentSessionId: string | null, extra: Partial<SessionIndexItem> = {}) =>
  ({ sessionId, parentSessionId, title: `Task ${sessionId}`, archived: false, ...extra }) as SessionIndexItem;

const event = (sessionId: string, seq: number, payload: AgentEventPayload) =>
  ({ id: `${sessionId}-${seq}`, sessionId, harness: "claude_code", seq, payload }) as AgentEvent;
const permission = (sessionId: string, seq: number, requestId: string) =>
  event(sessionId, seq, { type: "permission_requested", requestId, toolName: "Bash" } as AgentEventPayload);
const question = (sessionId: string, seq: number, requestId: string) =>
  event(sessionId, seq, { type: "questions_asked", requestId, questions: [] } as unknown as AgentEventPayload);
const decided = (sessionId: string, seq: number, requestId: string) =>
  event(sessionId, seq, { type: "permission_decided", requestId } as AgentEventPayload);

// atom → task → grandchild, plus an unrelated session and an archived task.
const items = [
  item("atom", null),
  item("task", "atom"),
  item("grandchild", "task"),
  item("other", null),
  item("archived", "atom", { archived: true }),
];
const live = {
  atom: [{ requestId: "own" }],
  task: [{ requestId: "p1" }],
  grandchild: [{ requestId: "g1" }],
  other: [{ requestId: "o1" }],
  archived: [{ requestId: "a1" }],
};

describe("atomAskSessions", () => {
  it("routes only the Atom's direct, unarchived children with an open ask", () => {
    expect(atomAskSessions("atom", items, live)).toEqual(["task"]);
  });

  it("never routes a grandchild's card to the Atom", () => {
    expect(atomAskSessions("atom", items, live)).not.toContain("grandchild");
    // It belongs to the task, which is its direct parent.
    expect(atomAskSessions("task", items, live)).toEqual(["grandchild"]);
  });

  it("drops a child once its live asks are gone", () => {
    expect(atomAskSessions("atom", items, { ...live, task: [] })).toEqual([]);
  });

  it("never routes the Atom's own cards to itself", () => {
    expect(atomAskSessions("atom", [item("atom", "atom")], live)).toEqual([]);
  });
});

describe("openAsks", () => {
  it("reads permission and question cards out of the child's log", () => {
    const events = [permission("task", 0, "p1"), question("task", 1, "q1")];
    const ids = openAsks(events, [{ requestId: "p1" }, { requestId: "q1" }]).map((a) => a.requestId);
    expect(ids).toEqual(["p1", "q1"]);
  });

  it("drops an ask answered in the task session", () => {
    const events = [permission("task", 0, "p1"), decided("task", 1, "p1")];
    expect(openAsks(events, [{ requestId: "p1" }])).toEqual([]);
  });

  it("drops an ask the live set no longer holds, as when the task ended first", () => {
    const events = [permission("task", 0, "p1")];
    expect(openAsks(events, [])).toEqual([]);
    expect(openAsks(events, undefined)).toEqual([]);
  });
});

describe("atomChildAsks", () => {
  const logs: Record<string, AgentEvent[]> = {
    task: [permission("task", 0, "p1")],
    grandchild: [permission("grandchild", 0, "g1")],
  };

  it("names the session each card comes from", () => {
    expect(atomChildAsks("atom", items, live, (id) => logs[id])).toEqual([
      { sessionId: "task", title: "Task task", ask: logs.task[0].payload },
    ]);
  });

  it("waits for a child's log before drawing its card", () => {
    expect(atomChildAsks("atom", items, live, () => undefined)).toEqual([]);
  });
});

describe("sameChildAsks", () => {
  const a = atomChildAsks("atom", items, live, () => [permission("task", 0, "p1")]);
  const b = atomChildAsks("atom", items, live, () => [permission("task", 0, "p1")]);

  it("holds the list while the same cards are open", () => {
    expect(sameChildAsks(a, b)).toBe(true);
  });

  it("moves when a card is answered or renamed", () => {
    expect(sameChildAsks(a, [])).toBe(false);
    expect(sameChildAsks(a, [{ ...a[0], title: "Renamed" }])).toBe(false);
  });
});

describe("the Waiting on you strip", () => {
  // atom → task (visible) → hidden grandchild, as `carbon session new --hidden` makes one.
  const tree = [item("atom", null), item("task", "atom"), item("grandchild", "task", { hidden: true })];
  const tasks = [{ item: tree[1], waiting: true }];
  const logs: Record<string, AgentEvent[]> = {
    task: [permission("task", 0, "p")],
    grandchild: [permission("grandchild", 0, "g")],
  };
  // The path App takes: the chat's cards, then what they leave uncovered, then the strip.
  const strip = (live: Record<string, { requestId: string }[]>, secrets: string[] = []) => {
    const cards = atomChildAsks("atom", tree, live, (id) => logs[id]);
    return { cards, rows: stripTasks(tasks, uncoveredAsks(tree, live, new Set(secrets), cards)).map((t) => t.item.sessionId) };
  };

  it("lists a task with its own card when a hidden grandchild is asking too", () => {
    const { cards, rows } = strip({ task: [{ requestId: "p" }], grandchild: [{ requestId: "g" }] });
    expect(cards.map((c) => c.ask.requestId)).toEqual(["p"]);
    expect(rows).toEqual(["task"]);
  });

  it("leaves out a task whose only wait is its own card, drawn in the chat", () => {
    const { cards, rows } = strip({ task: [{ requestId: "p" }] });
    expect(cards).toHaveLength(1);
    expect(rows).toEqual([]);
  });

  it("lists a task waiting on a secret request", () => {
    expect(strip({}, ["task"]).rows).toEqual(["task"]);
  });

  it("lists a task beside its own card when it also waits on a secret", () => {
    expect(strip({ task: [{ requestId: "p" }] }, ["task"]).rows).toEqual(["task"]);
  });

  it("lists a task whose hidden grandchild asks while the task has no card", () => {
    const { cards, rows } = strip({ grandchild: [{ requestId: "g" }] });
    expect(cards).toEqual([]);
    expect(rows).toEqual(["task"]);
  });

  it("lists a task whose card is live but not drawn, its log not loaded yet", () => {
    const live = { task: [{ requestId: "p" }] };
    const cards = atomChildAsks("atom", tree, live, () => undefined);
    expect(stripTasks(tasks, uncoveredAsks(tree, live, new Set(), cards))).toEqual(tasks);
  });

  it("lists every waiting task where no chat draws cards", () => {
    expect(stripTasks(tasks, undefined)).toEqual(tasks);
  });
});
