import { describe, expect, it } from "vitest";

import { stampTime } from "@/lib/format";
import { buildTranscript, messageRows, previewKey, timeStamps, transcriptStamps, type ShownRow } from "@/lib/transcript";
import type { AgentEvent, AgentEventPayload } from "@/types/events";

/// Fixed, so Today and Yesterday name known days: Sunday 6 Dec 2026, 3pm local.
const NOW = new Date(2026, 11, 6, 15, 0);
/// Pinned, so the literal labels below hold on a machine set to any locale.
const LOCALE = "en-US";

/// A local time as the ISO string an event carries.
const at = (month: number, day: number, hour: number, minute = 0, year = 2026) =>
  new Date(year, month, day, hour, minute).toISOString();

const row = (key: string, ts: string): ShownRow => ({ key, ts, turn: "t" });

const stamped = (rows: ShownRow[]) => [...timeStamps(rows).keys()];

describe("timeStamps", () => {
  it("stamps the first row", () => {
    expect(stamped([row("a", at(11, 6, 9)), row("b", at(11, 6, 9, 5))])).toEqual(["a"]);
  });

  it("stamps a gap of exactly an hour, not one of 59 minutes", () => {
    expect(stamped([row("a", at(11, 6, 9)), row("b", at(11, 6, 10))])).toEqual(["a", "b"]);
    expect(stamped([row("a", at(11, 6, 9)), row("b", at(11, 6, 9, 59))])).toEqual(["a"]);
  });

  it("measures each gap from the row before, not from the last stamp", () => {
    const rows = [row("a", at(11, 6, 9)), row("b", at(11, 6, 9, 40)), row("c", at(11, 6, 10, 20))];
    expect(stamped(rows)).toEqual(["a"]);
  });

  it("stamps the first row of a new local day, however small the gap", () => {
    expect(stamped([row("a", at(11, 5, 23, 50)), row("b", at(11, 6, 0, 5))])).toEqual(["a", "b"]);
  });

  it("skips a row with no readable time", () => {
    const rows = [row("a", at(11, 6, 9)), row("x", ""), row("b", at(11, 6, 9, 30))];
    expect(stamped(rows)).toEqual(["a"]);
  });

  it("stamps a row with its own time", () => {
    expect(timeStamps([row("a", at(11, 6, 9))]).get("a")).toBe(at(11, 6, 9));
  });
});

describe("stampTime", () => {
  it("names today and yesterday", () => {
    expect(stampTime(at(11, 6, 12, 51), NOW, LOCALE)).toBe("Today 12:51 PM");
    expect(stampTime(at(11, 5, 15, 20), NOW, LOCALE)).toBe("Yesterday 3:20 PM");
  });

  it("gives the weekday and date further back this year", () => {
    expect(stampTime(at(10, 3, 12, 51), NOW, LOCALE)).toBe("Tue, Nov 3 12:51 PM");
  });

  it("adds the year outside this one", () => {
    expect(stampTime(at(10, 3, 12, 51, 2025), NOW, LOCALE)).toBe("Mon, Nov 3, 2025 12:51 PM");
  });

  it("follows now across midnight", () => {
    const ts = at(11, 6, 23, 30);
    expect(stampTime(ts, NOW, LOCALE)).toBe("Today 11:30 PM");
    expect(stampTime(ts, new Date(2026, 11, 7, 0, 1), LOCALE)).toBe("Yesterday 11:30 PM");
  });

  it("draws nothing for a stamp it cannot read", () => {
    expect(stampTime("", NOW, LOCALE)).toBe("");
  });
});

let seq = 0;
function event(ts: string, payload: AgentEventPayload): AgentEvent {
  seq += 1;
  return { id: `e-${seq}`, sessionId: "s", harness: "claude_code", seq, ts, turnId: null, subagent: null, payload } as AgentEvent;
}
const prompt = (ts: string, text: string) =>
  event(ts, { type: "user_message", text, images: [], issues: [], mcpServers: [], baseline: null, queued: false, from: null, cwd: null } as AgentEventPayload);
/// A prompt another session or a routine sent, which the messages view hides.
const relayed = (ts: string, text: string, queued = false) =>
  event(ts, { type: "user_message", text, images: [], issues: [], mcpServers: [], baseline: null, queued,
    from: { sessionId: "sender", title: "Routine: Briefing", machine: null }, cwd: null } as AgentEventPayload);
const say = (ts: string, text: string, startedAt?: string) =>
  event(ts, { type: "assistant_text", block: null, text, startedAt } as AgentEventPayload);
const tool = (ts: string, callId: string) =>
  event(ts, { type: "tool_call_started", callId, name: "Bash", toolType: "other", input: {}, rawInput: null, title: null } as AgentEventPayload);
const toolDone = (ts: string, callId: string) =>
  event(ts, { type: "tool_call_completed", callId, result: { text: "", isError: false, structured: null, exitCode: null, durationMs: null, images: [] } } as AgentEventPayload);
const done = (ts: string, finalText: string | null) =>
  event(ts, { type: "turn_completed", status: "success", stopReason: null, finalText, usage: null, durationMs: null, head: null } as AgentEventPayload);

/// Every stamp a chat draws, as "message text → label", oldest first.
function drawn(log: AgentEvent[], view: "work" | "messages" = "messages"): string[] | null {
  const { turns, resultByCallId } = buildTranscript(log, false);
  const byTurn = transcriptStamps(view, turns, resultByCallId, NOW, { locale: LOCALE });
  if (!byTurn) return null;
  const text = new Map(log.map((e) => [e.id, "text" in e.payload ? e.payload.text : e.payload.type]));
  return messageRows(turns, resultByCallId).flatMap((r) => {
    const stamp = byTurn.get(r.turn)?.get(r.key);
    return stamp ? [`${text.get(r.key)} → ${stamp.label}`] : [];
  });
}

describe("transcriptStamps", () => {
  it("stamps prompts and replies after a quiet hour, and each new day", () => {
    const log = [
      prompt(at(11, 5, 9), "morning"),
      say(at(11, 5, 9, 1), "on it"),
      say(at(11, 5, 10, 30), "found it"),
      done(at(11, 5, 10, 30), "found it"),
      prompt(at(11, 6, 8), "next day"),
      say(at(11, 6, 8, 2), "sure"),
      done(at(11, 6, 8, 2), "sure"),
    ];
    expect(drawn(log)).toEqual([
      "morning → Yesterday 9:00 AM",
      "found it → Yesterday 10:30 AM",
      "next day → Today 8:00 AM",
    ]);
  });

  it("lets hidden tool calls neither open a gap nor break one", () => {
    // Tools run every 40 minutes, so a gap measured off them would never reach an hour.
    const quiet = [
      prompt(at(11, 6, 9), "go"),
      tool(at(11, 6, 9, 40), "c1"),
      toolDone(at(11, 6, 9, 41), "c1"),
      tool(at(11, 6, 10, 20), "c2"),
      toolDone(at(11, 6, 10, 21), "c2"),
      say(at(11, 6, 10, 30), "done"),
      done(at(11, 6, 10, 30), "done"),
    ];
    expect(drawn(quiet)).toEqual(["go → Today 9:00 AM", "done → Today 10:30 AM"]);

    // A tool two hours in, between messages ten minutes apart, opens no gap.
    const busy = [
      prompt(at(11, 6, 9), "go"),
      say(at(11, 6, 9, 5), "starting"),
      tool(at(11, 6, 11), "c1"),
      say(at(11, 6, 9, 15), "done"),
      done(at(11, 6, 9, 15), "done"),
    ];
    expect(drawn(busy)).toEqual(["go → Today 9:00 AM"]);
  });

  it("stamps the last words a turn never committed with the turn's close", () => {
    const log = [prompt(at(11, 6, 9), "go"), done(at(11, 6, 11), "late answer")];
    const { turns, resultByCallId } = buildTranscript(log, false);
    const byTurn = transcriptStamps("messages", turns, resultByCallId, NOW, { locale: LOCALE });
    expect([...(byTurn?.get(turns[0].key)?.values() ?? [])].map((s) => s.label)).toEqual(["Today 9:00 AM", "Today 11:00 AM"]);
  });

  it("never stamps a relayed prompt, only the reply drawn under it", () => {
    const log = [
      prompt(at(11, 6, 9), "typed"),
      say(at(11, 6, 9, 1), "ok"),
      done(at(11, 6, 9, 1), "ok"),
      relayed(at(11, 6, 12), "delivery"),
      say(at(11, 6, 12, 1), "routine ran"),
      done(at(11, 6, 12, 1), "routine ran"),
    ];
    expect(drawn(log)).toEqual(["typed → Today 9:00 AM", "routine ran → Today 12:01 PM"]);
  });

  it("measures gaps from the last visible row, across a hidden delivery", () => {
    // A delivery at 10:40 sits between a reply at 10:00 and the next visible row.
    // Counted, it would put 11:05 only 25 minutes after it and leave it unstamped.
    const after = (minute: number) => [
      prompt(at(11, 6, 9, 55), "go"),
      say(at(11, 6, 10), "first"),
      done(at(11, 6, 10), "first"),
      relayed(at(11, 6, 10, 40), "delivery"),
      say(at(11, 6, 11, minute - 60), "next"),
      done(at(11, 6, 11, minute - 60), "next"),
    ];
    expect(drawn(after(50))).toEqual(["go → Today 9:55 AM"]);
    expect(drawn(after(65))).toEqual(["go → Today 9:55 AM", "next → Today 11:05 AM"]);
  });

  it("puts a new day's line on its first visible row when a hidden prompt opens it", () => {
    const log = [
      prompt(at(11, 5, 23, 40), "late"),
      say(at(11, 5, 23, 41), "noted"),
      done(at(11, 5, 23, 41), "noted"),
      relayed(at(11, 6, 0, 5), "delivery"),
      say(at(11, 6, 0, 20), "overnight report"),
      done(at(11, 6, 0, 20), "overnight report"),
    ];
    expect(drawn(log)).toEqual(["late → Yesterday 11:40 PM", "overnight report → Today 12:20 AM"]);
  });

  it("keeps a relay queued into a running turn from moving the clock", () => {
    // Counted, the relay at 9:30 would leave 10:10 only 40 minutes after it.
    const log = [
      prompt(at(11, 6, 9), "go"),
      say(at(11, 6, 9, 5), "starting"),
      relayed(at(11, 6, 9, 30), "delivery", true),
      say(at(11, 6, 10, 10), "finished"),
    ];
    expect(drawn(log)).toEqual(["go → Today 9:00 AM", "finished → Today 10:10 AM"]);
  });

  it("stamps a reply still streaming hours after the last message", () => {
    const log = [prompt(at(11, 6, 9), "go"), say(at(11, 6, 9, 1), "thinking it over")];
    const { turns, resultByCallId } = buildTranscript(log, true);
    const turn = turns[0].key;
    const late = transcriptStamps("messages", turns, resultByCallId, NOW, { locale: LOCALE, preview: { turn, ts: at(11, 6, 11, 30) } });
    expect(late?.get(turn)?.get(previewKey(turn))?.label).toBe("Today 11:30 AM");
    const soon = transcriptStamps("messages", turns, resultByCallId, NOW, { locale: LOCALE, preview: { turn, ts: at(11, 6, 9, 20) } });
    expect(soon?.get(turn)?.has(previewKey(turn))).toBe(false);
  });

  it("draws none in a task's chat", () => {
    const log = [prompt(at(11, 5, 9), "go"), done(at(11, 5, 9, 1), "ok"), prompt(at(11, 6, 9), "again"), done(at(11, 6, 9, 1), "ok")];
    expect(drawn(log, "work")).toBeNull();
  });
});

/// A local time with seconds, for cases that sit seconds either side of a line.
const sec = (day: number, hour: number, minute: number, second: number) => new Date(2026, 11, day, hour, minute, second).toISOString();

/// The stamps a reply streaming from `opened` draws live, with the preview
/// standing in under the reply's text: what the reader sees before it commits.
function drawnStreaming(log: AgentEvent[], opened: string, text: string): string[] {
  const { turns, resultByCallId } = buildTranscript(log, true);
  const turn = turns.at(-1)!.key;
  const byTurn = transcriptStamps("messages", turns, resultByCallId, NOW, { locale: LOCALE, preview: { turn, ts: opened } })!;
  const names = new Map(log.map((e) => [e.id, "text" in e.payload ? e.payload.text : e.payload.type]));
  names.set(previewKey(turn), text);
  const rows = [...messageRows(turns, resultByCallId).map((r) => r.key), previewKey(turn)];
  return rows.flatMap((key) => {
    const stamp = [...byTurn.values()].find((m) => m.has(key))?.get(key);
    return stamp ? [`${names.get(key)} → ${stamp.label}`] : [];
  });
}

describe("a streamed reply's time, live and replayed", () => {
  // The server writes the block's opening time onto the committed reply as
  // `startedAt`; the preview is stamped from that same time. Replay reads the
  // persisted log, so each case checks streaming, commit and reload agree.
  const opened = sec(6, 9, 59, 50);
  /// `null` for a reply with no start time; `undefined` would take the default.
  const reply = (startedAt: string | null = opened) => say(sec(6, 10, 0, 10), "reply", startedAt ?? undefined);

  it("draws no line on a reply that began 59m50s after the last message, live or replayed", () => {
    const before = [prompt(at(11, 6, 9), "go")];
    expect(drawnStreaming(before, opened, "reply")).toEqual(["go → Today 9:00 AM"]);
    expect(drawn([...before, reply()])).toEqual(["go → Today 9:00 AM"]);
  });

  it("measures the next message's gap from when the reply began, live or replayed", () => {
    // 10:59:55 is 60m05s after the reply began, but only 59m45s after it committed.
    const log = [prompt(at(11, 6, 9), "go"), reply(), done(sec(6, 10, 0, 10), "reply"), prompt(sec(6, 10, 59, 55), "next")];
    expect(drawn(log)).toEqual(["go → Today 9:00 AM", "next → Today 10:59 AM"]);
  });

  it("keeps a reply begun before midnight on the old day, so the new day's line stays put", () => {
    const begun = sec(5, 23, 59, 50);
    const before = [prompt(sec(5, 23, 50, 0), "late")];
    expect(drawnStreaming(before, begun, "reply")).toEqual(["late → Yesterday 11:50 PM"]);
    const log = [...before, say(sec(6, 0, 0, 10), "reply", begun), done(sec(6, 0, 0, 10), "reply"), prompt(sec(6, 0, 1, 0), "next")];
    expect(drawn(log)).toEqual(["late → Yesterday 11:50 PM", "next → Today 12:01 AM"]);
  });

  it("reads a reply with no start time, from an older log or a harness that streams nothing, by its own time", () => {
    const log = [prompt(at(11, 6, 9), "go"), reply(null), done(sec(6, 10, 0, 10), "reply")];
    expect(drawn(log)).toEqual(["go → Today 9:00 AM", "reply → Today 10:00 AM"]);
  });
});
