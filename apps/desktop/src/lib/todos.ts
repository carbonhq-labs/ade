import { expandChecklistMessages } from "@/lib/markdownChecklist";
import type { AgentEvent, ToolResult } from "@/types/events";

export type Todo = {
  content: string;
  /// Unrecognised words read as pending, the safe direction: a list item drawn
  /// as not-done is wrong about one row, where dropping it hides work.
  status: "pending" | "in_progress" | "completed";
  id?: string;
};

/// Whether a call is a task list write at all. Claude Code's `TodoWrite` and
/// grok's `todo_write` are the same tool under two spellings, and Codex's
/// `update_plan` is the same act under its own keys (`plan`, `step`).
///
/// Claude Code's `TaskCreate`/`TaskUpdate` are deliberately absent: each names
/// one task, so no single call draws a list and their rows keep their arguments.
///
/// Asked separately from reading the list, because a *merge* update carries no
/// item text at all — so "is this a todo call" and "does this call draw a
/// checklist" are two questions, and the row's arguments have to be dropped on
/// the first rather than the second or a merge expands onto its own JSON.
export function isTodoCall(toolName: string): boolean {
  return toolName === "TodoWrite" || toolName === "todo_write" || toolName === "update_plan"
    || /^mcp__carbon_progress_*__update_checklist$/.test(toolName);
}

type Written = { merge: boolean; items: { id?: string; content?: string; status?: Todo["status"] }[] };

/// Codex's live protocol spells it `inProgress` where its own rollout log and
/// every other harness spell it `in_progress`.
function statusOf(raw: unknown): Todo["status"] {
  if (raw === "completed") return "completed";
  return raw === "in_progress" || raw === "inProgress" ? "in_progress" : "pending";
}

/// What a list-writing call says, without deciding what it means for the list.
function written(input: unknown): Written | null {
  if (!input || typeof input !== "object") return null;
  const call = input as Record<string, unknown>;
  const rows = Array.isArray(call.todos) ? call.todos : call.plan;
  if (!Array.isArray(rows)) return null;

  const items = rows.flatMap((raw): Written["items"] => {
    if (!raw || typeof raw !== "object") return [];
    const item = raw as Record<string, unknown>;
    const text = item.content ?? item.step;
    return [
      {
        id: typeof item.id === "string" ? item.id : undefined,
        content: typeof text === "string" && text ? text : undefined,
        status: typeof item.status === "string" ? statusOf(item.status) : undefined,
      },
    ];
  });

  return rows.length === 0 || items.length > 0 ? { merge: call.merge === true, items } : null;
}

/// The task list a single call carries, or `null` where it carries none.
///
/// This is the *row's* reading, so it answers for a call in isolation: a merge
/// update naming ids and statuses and no text has nothing to draw, and says so
/// rather than inventing rows. The panel reads the whole log instead — see
/// `currentTodos`.
export function todoList(toolName: string, input: unknown): Todo[] | null {
  if (!isTodoCall(toolName)) return null;
  const call = written(input);
  if (!call) return null;

  const list = call.items.flatMap<Todo>((item) =>
    item.content ? [{ content: item.content, status: item.status ?? "pending", id: item.id }] : [],
  );
  return list.length > 0 ? list : null;
}

/// Folds one write onto the list before it.
///
/// **`merge` is grok's, and getting it wrong lost the whole list.** A merge
/// update names `id` and `status` and *no content at all*, so read as a list in
/// its own right it is three items with nothing to say — which is how a session
/// that had ticked every box ended up drawing its raw JSON instead of a
/// checklist. Matched on `id` alone, which is the only thing such an update
/// carries; an id the list has not met is appended where it brings text of its
/// own and dropped where it does not, since a row with no words is not a row.
function fold(previous: Todo[] | null, call: Written): Todo[] | null {
  if (!call.merge && !call.items.length) return [];
  if (!call.merge || !previous) {
    const list = call.items.flatMap<Todo>((item) =>
      item.content ? [{ content: item.content, status: item.status ?? "pending", id: item.id }] : [],
    );
    // A write that replaces the list with nothing drawable leaves the previous
    // one standing: losing the list is the worse of the two wrong answers.
    return list.length > 0 ? list : previous;
  }

  const merged = previous.map((todo) => {
    const update = call.items.find((item) => item.id !== undefined && item.id === todo.id);
    return update ? { ...todo, status: update.status ?? todo.status, content: update.content ?? todo.content } : todo;
  });

  const seen = new Set(previous.map((todo) => todo.id));
  const added = call.items.flatMap<Todo>((item) =>
    item.content && !seen.has(item.id)
      ? [{ content: item.content, status: item.status ?? "pending", id: item.id }]
      : [],
  );

  return [...merged, ...added];
}

/// Whether the agent has started a *different* list, rather than ticking an
/// item off the one it was already working through.
///
/// This is what the panel opens itself on, and the distinction is the whole
/// reason it can: `todo_write` fires on every status change, so a rule reading
/// "the list moved" would yank the pane open several times a turn. A list the
/// reader has already been shown does not need showing again — but a session
/// that finishes its plan and starts on something else does.
///
/// The test is **no shared item text**. A tick keeps every line, adding a step
/// keeps most, and replacing the work replaces all of them — so overlap is a
/// cleaner signal than any threshold, and it needs nothing remembered beyond
/// the previous list.
export function startsNewList(previous: Todo[] | null, next: Todo[]): boolean {
  if (!previous || previous.length === 0) return true;
  const before = new Set(previous.map((todo) => todo.content));
  return !next.some((todo) => before.has(todo.content));
}

/// Fold one agent’s events into checklists anchored at their first report.
export function checklistHistory(source: AgentEvent[]) {
  const { events, markdownReports } = expandChecklistMessages(source);
  const results = new Map<string, ToolResult>();
  for (const { payload } of events) {
    if (payload.type === "tool_call_completed") results.set(payload.callId, payload.result);
  }
  const cards = new Map<AgentEvent, Todo[]>();
  const consumed = new Set<AgentEvent>();
  let anchor: AgentEvent | null = null;
  let list: Todo[] = [];
  let turn = 0;
  let lastWriteTurn = 0;
  let hasSnapshot = false;
  let needsEarlierTasks = false;

  for (const event of events) {
    const p = event.payload;
    if (p.type === "user_message" && !p.queued) turn++;
    let next: Todo[];
    let newPlan = false;
    let replacement = false;
    if (p.type === "task_list_updated") {
      next = p.todos;
      if (markdownReports.has(event)) {
        // An unchecked box can still be in progress. Native updates also need their original IDs.
        next = next.map((todo, index) => {
          const previous = list[index]?.content === todo.content ? list[index] : list.find(item => item.content === todo.content);
          if (!previous) return todo;
          const status = previous.status === "in_progress" && todo.status === "pending" ? previous.status : todo.status;
          return { ...previous, status };
        });
      }
      replacement = true;
    } else if (p.type === "tool_call_started") {
      const result = results.get(p.callId);
      if (result?.isError) continue;
      const input = (p.input ?? {}) as Record<string, unknown>;
      if (p.name === "TaskCreate") {
        if (typeof input.subject !== "string" || !input.subject) continue;
        const id = result && createdTaskId(result);
        if (result && !id) continue;
        newPlan = list.every((todo) => todo.status === "completed");
        if (!hasSnapshot) needsEarlierTasks = true;
        const todo: Todo = { content: input.subject, status: "pending", ...(id && { id }) };
        next = [...(newPlan ? [] : list), todo];
      } else if (p.name === "TaskUpdate") {
        if (typeof input.taskId !== "string" || !input.taskId) continue;
        if (!hasSnapshot) needsEarlierTasks = true;
        if (!list.some((todo) => todo.id === input.taskId)) continue;
        next = input.status === "deleted" ? list.filter((todo) => todo.id !== input.taskId)
          : list.map((todo) => todo.id !== input.taskId ? todo : {
              ...todo,
              status: typeof input.status === "string" ? statusOf(input.status) : todo.status,
              content: typeof input.subject === "string" && input.subject ? input.subject : todo.content,
            });
      } else if (isTodoCall(p.name)) {
        const call = written(p.input);
        if (!call) continue;
        if (call.merge && !hasSnapshot) needsEarlierTasks = true;
        next = fold(list, call) ?? [];
        replacement = !call.merge && (call.items.length === 0 || call.items.some((item) => item.content));
      } else {
        continue;
      }
    } else {
      continue;
    }

    if (replacement) {
      if (!markdownReports.has(event)) hasSnapshot = true;
      const finished = list.every((todo) => todo.status === "completed");
      const laterTurn = turn !== lastWriteTurn;
      newPlan = ((finished || laterTurn) && startsNewList(list, next))
        || (finished && laterTurn && next.some((todo) => todo.status !== "completed"));
    }
    consumed.add(event);
    if (next.length === 0) {
      const deleted = p.type === "tool_call_started" && p.name === "TaskUpdate";
      if (anchor && (deleted || list.some((todo) => todo.status !== "completed"))) cards.delete(anchor);
      anchor = null;
    } else {
      if (!anchor || newPlan) {
        anchor = event;
      }
      cards.set(anchor, next);
    }
    list = next;
    lastWriteTurn = turn;
  }
  const rows = consumed.size === 0 ? events : events.flatMap((event): AgentEvent[] => {
    const todos = cards.get(event);
    if (todos) return [{ ...event, payload: { type: "task_list_updated", todos } }];
    return consumed.has(event) ? [] : [event];
  });
  return { rows, current: list.length ? list : null, needsEarlierTasks };
}

export function currentTodos(events: AgentEvent[]): Todo[] | null {
  return checklistHistory(events.filter((event) => !event.subagent)).current;
}

function createdTaskId(result: { text: string; structured?: unknown }): string | null {
  const task = (result.structured as { task?: { id?: unknown } } | null | undefined)?.task;
  if (typeof task?.id === "string" && task.id) return task.id;
  return /Task #(\S+) created/.exec(result.text)?.[1] ?? null;
}
