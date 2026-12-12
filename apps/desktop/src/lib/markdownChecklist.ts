import { Lexer, type Token, type Tokens } from "marked";
import type { AgentEvent, ChecklistItem } from "@/types/events";

function taskItems(token: Token): ChecklistItem[] | null {
  if (token.type !== "list") return null;
  const items: Tokens.ListItem[] = token.items;
  const isFlatChecklist = items.every(item =>
    item.task && item.text.trim() &&
    item.tokens.every(block => ["checkbox", "text", "paragraph", "space"].includes(block.type)),
  );
  if (!isFlatChecklist) return null;
  return items.map(item => ({ content: item.text.trim(), status: item.checked ? "completed" : "pending" }));
}

function splitChecklist(event: AgentEvent) {
  const p = event.payload;
  if (p.type !== "assistant_text" || !/^ {0,3}(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s/m.test(p.text)) return null;
  const tokens = Lexer.lex(p.text);
  const lists = tokens.flatMap((token, index) => {
    const todos = taskItems(token);
    return todos ? [{ index, todos }] : [];
  });
  // Several separately introduced lists can describe alternatives rather than one progress report.
  if (lists.length !== 1) return null;
  const [{ index, todos }] = lists;
  const prose = (part: Token[]) => part.map(token => token.raw).join("").replace(/^\n+|\n+$/g, "");
  const before = prose(tokens.slice(0, index));
  const after = prose(tokens.slice(index + 1));
  const rows: AgentEvent[] = [];
  if (before) rows.push({ ...event, payload: { ...p, text: before } });
  const report: AgentEvent = { ...event, id: `${event.id}/tasks`, payload: { type: "task_list_updated", todos } };
  rows.push(report);
  if (after) rows.push({ ...event, id: `${event.id}/after-tasks`, payload: { ...p, text: after } });
  return { rows, report, original: p.text, finalText: after || before };
}

const cache = new WeakMap<AgentEvent, ReturnType<typeof splitChecklist>>();

// Keep the split rows stable when live updates rebuild the same transcript.
export function expandChecklistMessages(events: AgentEvent[]) {
  const markdownReports = new Set<AgentEvent>();
  let last: ReturnType<typeof splitChecklist> = null;
  const rows: AgentEvent[] = [];
  for (const event of events) {
    const p = event.payload;
    if (p.type === "assistant_text") {
      if (!cache.has(event)) cache.set(event, splitChecklist(event));
      last = cache.get(event) ?? null;
      if (last) {
        markdownReports.add(last.report);
        rows.push(...last.rows);
        continue;
      }
    } else if (p.type === "turn_completed") {
      // The collapsed answer can echo the original Markdown even after its list became a card.
      if (last && p.status === "success" && (p.finalText === last.original || p.finalText === null)) {
        rows.push({ ...event, payload: { ...p, finalText: last.finalText } });
        last = null;
        continue;
      }
      last = null;
    } else if (p.type === "user_message" && !p.queued) {
      last = null;
    }
    rows.push(event);
  }
  return { events: rows, markdownReports };
}
