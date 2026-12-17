import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { surfaceView } from "@/lib/surfaceCard";
import { buildTranscript, drawsSameTurn, hasFinalMessage, foldedMedia, isToolGroup, messageView, newestRow, rendersRow, segmentMedia, segmentWork, sessionMedia, surfaceKind, turnStartedAt, type ToolGroup, type Turn, type WorkItem } from "@/lib/transcript";
import type { AgentEvent, AgentEventPayload, ToolResult } from "@/types/events";

/// Only the envelope fields `buildTranscript` orders and keys by are filled;
/// the rest has no bearing on the two rules under test.
function event(seq: number, payload: AgentEventPayload): AgentEvent {
  return {
    id: `e-${seq}`,
    sessionId: "s",
    harness: "claude_code",
    seq,
    ts: "2026-08-13T00:00:00Z",
    turnId: null,
    subagent: null,
    payload,
    raw: null,
  } as AgentEvent;
}

/// A segment's trailing item, where it is an event rather than a card.
function eventOf(item: WorkItem | null | undefined): AgentEvent | undefined {
  return item && !isToolGroup(item) ? item : undefined;
}

function prompt(seq: number, text: string, queued: boolean): AgentEvent {
  return event(seq, {
    type: "user_message",
    text,
    images: [],
    issues: [],
    mcpServers: [],
    baseline: null,
    queued,
    from: null,
    cwd: null,
  });
}

function callStarted(seq: number, callId: string, input: Record<string, string> = {}, name = "Bash"): AgentEvent {
  return event(seq, {
    type: "tool_call_started",
    callId,
    name,
    toolType: "other",
    input,
    rawInput: null,
    title: null,
  } as AgentEventPayload);
}

function completed(seq: number, finalText: string | null = null): AgentEvent {
  return event(seq, {
    type: "turn_completed",
    status: "success",
    stopReason: null,
    finalText,
    usage: null,
    durationMs: null,
    head: null,
  } as AgentEventPayload);
}

/// A turn that ended badly. `stopReason` is what tells a real failure from the
/// reader's own Stop, which closes as an error too and draws no row for it.
function failed(
  seq: number,
  finalText: string | null,
  stopReason: string | null = null,
): AgentEvent {
  return event(seq, {
    type: "turn_completed",
    status: "error",
    stopReason,
    finalText,
    usage: null,
    durationMs: null,
    head: null,
  } as AgentEventPayload);
}

function text(seq: number, body: string): AgentEvent {
  return event(seq, {
    type: "assistant_text",
    block: null,
    text: body,
  } as AgentEventPayload);
}

/// The text `buildTranscript` files into `resultByCallId` for a call nothing can
/// finish. Matched on rather than imported because it is deliberately private.
const ABANDONED = /session ended/;

describe("a queued prompt", () => {
  /// The whole point of the flag. A queued prompt was typed into a turn that was
  /// already running, so the calls open in front of it are still live — marking
  /// them abandoned would stop a running tool's row shimmering while it works.
  it("leaves the tool calls open in front of it running", () => {
    const { resultByCallId } = buildTranscript(
      [prompt(0, "go", false), callStarted(1, "c1"), prompt(2, "and also", true)],
      true,
    );

    expect(resultByCallId.get("c1")).toBeUndefined();
  });

  /// The rule it inverts has to keep working, or a queued prompt would be the
  /// only thing holding it up.
  it("still abandons them when the prompt is an ordinary one", () => {
    const { resultByCallId } = buildTranscript(
      [prompt(0, "go", false), callStarted(1, "c1"), prompt(2, "never mind", false)],
      true,
    );

    expect(resultByCallId.get("c1")?.text).toMatch(ABANDONED);
  });

  /// The CLI folds a queued prompt into the running turn and emits one
  /// `turn_completed` for the pair. Cutting a turn here would leave the first
  /// permanently open and hand it the rest of the first turn's work.
  it("renders inside the running turn rather than opening one", () => {
    const { turns } = buildTranscript(
      [
        prompt(0, "go", false),
        callStarted(1, "c1"),
        prompt(2, "and also", true),
        completed(3),
      ],
      false,
    );

    expect(turns).toHaveLength(1);
    expect(turns[0].completed).not.toBeNull();
    // It draws a row where it was typed — the count is what the collapsed
    // summary reads, so a prompt that rendered but didn't count would misreport.
    expect(turns[0].work.some((w) => "payload" in w && w.payload.type === "user_message")).toBe(
      true,
    );
  });

  /// It stays on screen through a collapse, so it is not a row the toggle
  /// promises to reveal. Counting it would offer a toggle over rows already
  /// visible — and in the one-call case, over nothing at all.
  it("does not count toward the rows a collapse would hide", () => {
    const withQueued = buildTranscript(
      [prompt(0, "go", false), callStarted(1, "c1"), prompt(2, "and also", true), completed(3)],
      false,
    );
    const without = buildTranscript(
      [prompt(0, "go", false), callStarted(1, "c1"), completed(2)],
      false,
    );

    expect(withQueued.turns[0].rows).toBe(without.turns[0].rows);
  });

  /// It renders, so it breaks a run of same-tool calls rather than being held
  /// and re-emitted after the group — which would move it away from the point in
  /// the turn where it was actually typed.
  it("splits a run of tool calls rather than folding into the group", () => {
    const { turns } = buildTranscript(
      [
        prompt(0, "go", false),
        callStarted(1, "c1"),
        callStarted(2, "c2"),
        prompt(3, "and also", true),
        callStarted(4, "c3"),
        callStarted(5, "c4"),
        completed(6),
      ],
      false,
    );

    const kinds = turns[0].work.map((w) =>
      "kind" in w ? "group" : w.payload.type,
    );
    expect(kinds).toEqual(["group", "user_message", "group"]);
  });

  /// A log replayed from a truncation can open on one, and it has to have
  /// somewhere to go rather than being dropped.
  it("opens a turn when there is none to join", () => {
    const { turns } = buildTranscript([prompt(0, "orphan", true)], false);

    expect(turns).toHaveLength(1);
    expect(turns[0].prompt?.payload.type).toBe("user_message");
  });
});

describe("a turn that closed without finalText", () => {
  /// An interrupt closes the turn with `finalText: null`. Falling back to the
  /// last message keeps the collapsed view ending on what the agent last said,
  /// instead of filing that message behind the summary with everything else.
  it("falls back to its last message", () => {
    const { turns } = buildTranscript(
      [
        prompt(0, "go", false),
        text(1, "partial answer"),
        callStarted(2, "c1"),
        completed(3),
      ],
      false,
    );

    expect(turns[0].finalText).toBe("partial answer");
  });

  /// A turn nothing ever closed shows its work loose — the fallback is for a
  /// closed turn's collapsed view, and this one never collapses.
  it("does not fall back while the turn is unclosed", () => {
    const { turns } = buildTranscript(
      [prompt(0, "go", false), text(1, "partial answer")],
      true,
    );

    expect(turns[0].finalText).toBeNull();
  });
});

describe("a failed turn whose sentence arrived twice", () => {
  const OAUTH = "Failed to authenticate: OAuth session expired and could not be refreshed";

  function textRows(turn: Turn) {
    return turn.work.filter(
      (item) => !isToolGroup(item) && item.payload.type === "assistant_text",
    );
  }

  /// The harness sends its failure sentence as an ordinary message *and* on
  /// `finalText`, so an expired login drew the same line in white and again in
  /// red. The red row wins, so the block is dropped from the turn.
  it("drops the trailing block the red row repeats", () => {
    const { turns } = buildTranscript(
      [prompt(0, "go", false), text(1, OAUTH), failed(2, OAUTH)],
      false,
    );

    expect(textRows(turns[0])).toHaveLength(0);
    expect(turns[0].finalText).toBeNull();
    expect(turns[0].messages).toBe(0);
    expect(turns[0].rows).toBe(0);
  });

  /// Dropping the block must not drop the sentence: the closing event still
  /// carries it, which is what the red row draws from.
  it("leaves the sentence on the closing event", () => {
    const { turns } = buildTranscript(
      [prompt(0, "go", false), text(1, OAUTH), failed(2, OAUTH)],
      false,
    );

    const payload = turns[0].completed?.payload;
    expect(payload?.type === "turn_completed" && payload.finalText).toBe(OAUTH);
  });

  /// The match is on the whole block, never a substring — an agent narrating an
  /// error it went on to recover from keeps its words even when the turn later
  /// fails with that same wording inside them.
  it("keeps a message that merely contains the sentence", () => {
    const { turns } = buildTranscript(
      [prompt(0, "go", false), text(1, `I tried, but: ${OAUTH}. Retrying.`), failed(2, OAUTH)],
      false,
    );

    expect(textRows(turns[0])).toHaveLength(1);
  });

  /// Only the turn's *last* rendered row can be the echo. A message before the
  /// agent went back to work is its own statement, whatever the turn failed
  /// with afterwards.
  it("keeps a matching message that is not the trailing row", () => {
    const { turns } = buildTranscript(
      [prompt(0, "go", false), text(1, OAUTH), callStarted(2, "c1"), failed(3, OAUTH)],
      false,
    );

    expect(textRows(turns[0])).toHaveLength(1);
  });

  /// A user's own Stop closes the turn as an error and deliberately draws no
  /// red row, so there is nothing to be duplicated by — dropping the block
  /// there would take the agent's last words off screen entirely.
  it("keeps the block when the abort draws no row", () => {
    const { turns } = buildTranscript(
      [prompt(0, "go", false), text(1, OAUTH), failed(2, OAUTH, "aborted_streaming")],
      false,
    );

    expect(textRows(turns[0])).toHaveLength(1);
  });

  /// A successful turn's `finalText` is the ordinary duplicate the collapsed
  /// view already handles by standing in for the message, not by dropping it.
  it("leaves a successful turn's own duplicate alone", () => {
    const { turns } = buildTranscript(
      [prompt(0, "go", false), text(1, "all done"), completed(2, "all done")],
      false,
    );

    expect(textRows(turns[0])).toHaveLength(1);
    expect(turns[0].finalText).toBe("all done");
  });
});

describe("segmentWork", () => {
  it("keeps each generation in place and draws its result once across a queued prompt", () => {
    const first = callStarted(1, "a", {}, "mcp__art__generate_image");
    const second = callStarted(2, "b", {}, "mcp__art__generate_image");
    const queued = prompt(3, "Keep both", true);
    const log = [first, second, queued];
    const live = buildTranscript(log, true);
    expect(segmentWork(live.turns[0], live.resultByCallId).map((s) => s.trailing)).toEqual([...log, null]);
    const image = { path: "/attachments/poster.png", url: null, mimeType: "image/png" };
    const output = event(4, { type: "tool_call_completed", callId: "b", result: {
      text: "", images: [image], isError: false, structured: null, exitCode: null, durationMs: null,
    } });
    const done = buildTranscript([...log, output, completed(5)], false);
    const segments = segmentWork(done.turns[0]);
    expect(segments.map((s) => s.trailing)).toEqual([...log, null]);
    expect(segments.flatMap((s) => segmentMedia(s.items, null, done.resultByCallId))).toEqual([]);
    expect(done.resultByCallId.get("b")?.images).toEqual([image]);
    expect(done.resultByCallId.get("a")?.text).toMatch(ABANDONED);
  });

  /// The collapsed view's whole reason: work is cut at each queued prompt so
  /// the prompt stays after the stretch it interrupted rather than bunching
  /// with the other prompts once the rows between them are hidden.
  it("cuts the work at each queued prompt", () => {
    const { turns } = buildTranscript(
      [
        prompt(0, "go", false),
        callStarted(1, "c1"),
        callStarted(2, "c2"),
        prompt(3, "and also", true),
        callStarted(4, "c3"),
        completed(5),
      ],
      false,
    );

    const segments = segmentWork(turns[0]);
    expect(segments).toHaveLength(2);
    expect(segments[0].toolCalls).toBe(2);
    expect(segments[0].trailing).not.toBeNull();
    expect(segments[1].toolCalls).toBe(1);
    expect(segments[1].trailing).toBeNull();
  });

  it("keeps each reply outside folded work, including the final answer", () => {
    const { turns } = buildTranscript(
      [
        prompt(0, "go", false),
        callStarted(1, "c1"),
        prompt(2, "and also", true),
        callStarted(3, "c2"),
        text(4, "done"),
        completed(5, "done"),
      ],
      false,
    );

    const segments = segmentWork(turns[0]);
    expect(segments.map(s => eventOf(s.trailing)?.id)).toEqual(["e-2", "e-4", undefined]);
    expect(segments.map(s => s.rows)).toEqual([1, 1, 0]);
    expect(hasFinalMessage(segments, "done")).toBe(true);
  });

  it("keeps intermediate replies and errors visible even during long runs", () => {
    const { turns } = buildTranscript([prompt(0, "go", false), text(1, "Checking"),
      callStarted(2, "check"), event(3, { type: "error", message: "Unavailable" } as AgentEventPayload),
      text(4, "Retrying"), callStarted(5, "retry"), completed(6, "Recovered")]);
    const segments = segmentWork(turns[0]);
    expect(segments.map(s => eventOf(s.trailing)?.id)).toEqual(["e-1", "e-3", "e-4", undefined]);
    expect(hasFinalMessage(segments, "Recovered")).toBe(false);
  });

  /// Two prompts with nothing between them: the empty stretch draws no summary
  /// line, so `rows` has to say so.
  it("gives an empty stretch zero rows", () => {
    const { turns } = buildTranscript(
      [
        prompt(0, "go", false),
        callStarted(1, "c1"),
        prompt(2, "first", true),
        prompt(3, "second", true),
        callStarted(4, "c2"),
        completed(5),
      ],
      false,
    );

    const segments = segmentWork(turns[0]);
    expect(segments).toHaveLength(3);
    expect(segments[1].rows).toBe(0);
  });

  /// A build still running when the reader types must not fold away with the
  /// stretch it sits in, or the transcript stands still with no reason shown.
  it("keeps a closed stretch unfolded while a call in it runs", () => {
    const answered = event(5, {
      type: "tool_call_completed",
      callId: "c1",
      result: { text: "", isError: false, structured: null, exitCode: null, durationMs: null, images: [] },
    } as AgentEventPayload);
    const log = [prompt(0, "go", false), callStarted(1, "c1"), prompt(3, "and also", true), callStarted(4, "c2")];

    const running = buildTranscript(log, true);
    const [closed, last] = segmentWork(running.turns[0], running.resultByCallId);
    expect(closed.running).toBe(true);
    expect(last.running).toBe(true);

    const done = buildTranscript([...log, answered], true);
    const [settled] = segmentWork(done.turns[0], done.resultByCallId);
    expect(settled.running).toBe(false);
  });
});

describe("subagent runs", () => {
  /// The envelope's `id` is the spawning call, the payload's `agentId` is the
  /// harness's task handle, and `stop_task` names the second. Confusing them is
  /// silent — the CLI answers success for an id it does not hold — so the panel
  /// has to read it off the lifecycle events rather than off the key.
  function lifecycle(
    seq: number,
    toolUseId: string,
    payload: AgentEventPayload,
  ): AgentEvent {
    return {
      ...event(seq, payload),
      subagent: { id: toolUseId, label: "general-purpose" },
    } as AgentEvent;
  }

  function started(seq: number, toolUseId: string, taskId: string): AgentEvent {
    return lifecycle(seq, toolUseId, {
      type: "subagent_started",
      agentId: taskId,
      label: "general-purpose",
      description: `run ${taskId}`,
      prompt: null,
    } as AgentEventPayload);
  }

  it("carries the task id the stop control needs, not the spawning call's", () => {
    const { subagents } = buildTranscript(
      [callStarted(0, "toolu_1", {}, "Task"), started(1, "toolu_1", "a34397eb")],
      true,
    );

    expect(subagents).toHaveLength(1);
    expect(subagents[0].id).toBe("toolu_1");
    expect(subagents[0].taskId).toBe("a34397eb");
  });

  /// Newest first. The list only grows, and the run worth acting on is the one
  /// that just started — at the bottom it sat below every finished run in the
  /// session.
  it("lists the newest run first", () => {
    const { subagents, subagentById } = buildTranscript(
      [
        callStarted(0, "toolu_1", {}, "Task"),
        started(1, "toolu_1", "task-a"),
        callStarted(2, "toolu_2", {}, "Task"),
        started(3, "toolu_2", "task-b"),
      ],
      true,
    );

    expect(subagents.map((r) => r.taskId)).toEqual(["task-b", "task-a"]);
    // Lookups by id must be unaffected — the chat opens a run from its own row.
    expect(subagentById.get("toolu_1")?.taskId).toBe("task-a");
  });

  /// A run with no lifecycle event yet has nothing to stop by, and the panel
  /// reads null as "not stoppable" rather than falling back to the call id.
  it("leaves the task id null until a lifecycle event names it", () => {
    const { subagents } = buildTranscript(
      [
        callStarted(0, "toolu_1", {}, "Task"),
        lifecycle(1, "toolu_1", {
          type: "assistant_text",
          block: null,
          text: "working",
        } as AgentEventPayload),
      ],
      true,
    );

    expect(subagents[0].taskId).toBeNull();
  });
});

describe("a tool call that came back with pictures", () => {
  function readStarted(seq: number, callId: string, path: string): AgentEvent {
    return event(seq, {
      type: "tool_call_started",
      callId,
      name: "Read",
      toolType: "file_read",
      input: { file_path: path },
      rawInput: null,
      title: null,
    } as AgentEventPayload);
  }

  function readCompleted(seq: number, callId: string, images: number): AgentEvent {
    return event(seq, {
      type: "tool_call_completed",
      callId,
      result: {
        text: "",
        isError: false,
        structured: null,
        exitCode: null,
        durationMs: null,
        images: Array.from({ length: images }, (_, i) => ({
          path: `/archived/${i}.png`,
          url: null,
          mimeType: "image/png",
        })),
      },
    } as AgentEventPayload);
  }

  /// "Read 2 files" is an honest summary of two files and no summary at all of
  /// two screenshots — the row draws them unopened because they are the whole of
  /// what the call returned, and a group puts them back behind a click.
  it("stays its own row instead of joining the run", () => {
    const { turns } = buildTranscript(
      [
        prompt(0, "look", false),
        readStarted(1, "c1", "/tmp/shot.png"),
        readCompleted(2, "c1", 1),
        readStarted(3, "c2", "/src/a.ts"),
        readCompleted(4, "c2", 0),
        readStarted(5, "c3", "/src/b.ts"),
        readCompleted(6, "c3", 0),
        completed(7, "done"),
      ],
      false,
    );

    const work = turns[0].work;
    expect(work.filter((item) => "kind" in item && item.kind === "tool_group")).toHaveLength(1);
    expect(
      work.some(
        (item) => !("kind" in item) && item.payload.type === "tool_call_started" && item.payload.callId === "c1",
      ),
    ).toBe(true);
  });

  /// The rule it bends has to keep working, or every run of reads would come
  /// apart on a result nobody looked at.
  it("leaves an ordinary run grouped", () => {
    const { turns } = buildTranscript(
      [
        prompt(0, "look", false),
        readStarted(1, "c1", "/src/a.ts"),
        readCompleted(2, "c1", 0),
        readStarted(3, "c2", "/src/b.ts"),
        readCompleted(4, "c2", 0),
        completed(5, "done"),
      ],
      false,
    );

    expect(
      turns[0].work.filter((item) => "kind" in item && item.kind === "tool_group"),
    ).toHaveLength(1);
  });

  /// `Reasoning` draws nothing for an empty or encrypted block, so neither may
  /// break the run it lands inside.
  it("stays grouped across reasoning that draws nothing", () => {
    const reasoning = (seq: number, text: string, encrypted: boolean) =>
      event(seq, { type: "reasoning", block: null, text, encrypted });
    const { turns } = buildTranscript(
      [
        prompt(0, "look", false),
        readStarted(1, "c1", "/src/a.ts"),
        reasoning(2, "", false),
        readStarted(3, "c2", "/src/b.ts"),
        reasoning(4, "opaque", true),
        readStarted(5, "c3", "/src/c.ts"),
        completed(6, "done"),
      ],
      false,
    );

    const groups = turns[0].work.filter(isToolGroup);
    expect(groups).toHaveLength(1);
    expect(groups[0].calls).toHaveLength(3);
  });
});

describe("a call whose background task the child still holds", () => {
  const spawn = (seq: number, callId: string, taskId: string): AgentEvent => ({
    ...event(seq, {
      type: "subagent_started",
      agentId: taskId,
      label: "Explore",
      description: null,
      prompt: null,
    } as AgentEventPayload),
    subagent: { id: callId, label: "Explore" },
  });

  /// The turn ends on its `result` now, so the session reads idle while a
  /// background subagent still runs. Its call must not flicker to "never
  /// finished" in the gap before the report-back turn brings its result.
  it("stays pending after the turn ends", () => {
    const { resultByCallId } = buildTranscript(
      [prompt(0, "go", false), callStarted(1, "c1", {}, "Task"), spawn(2, "c1", "t1"), completed(3)],
      false,
      new Set(["t1"]),
    );

    expect(resultByCallId.get("c1")).toBeUndefined();
  });

  /// A new prompt ordinarily closes the book on every open call. A task the
  /// child still holds is the exception: the prompt proves nothing about it.
  it("survives a later prompt too", () => {
    const { resultByCallId } = buildTranscript(
      [callStarted(0, "c1", {}, "Task"), spawn(1, "c1", "t1"), completed(2), prompt(3, "next", false)],
      true,
      new Set(["t1"]),
    );

    expect(resultByCallId.get("c1")).toBeUndefined();
  });

  /// A background task's call answers at once ("running in background with
  /// ID …") and its run never completes, so the row must read it off the
  /// result rather than shimmer for the rest of the session.
  it("reads as background once the spawning call has answered", () => {
    const answered = (seq: number, callId: string): AgentEvent =>
      event(seq, {
        type: "tool_call_completed",
        callId,
        result: { text: "", isError: false, structured: null, exitCode: null, durationMs: null, images: [] },
      } as AgentEventPayload);

    const { subagentById } = buildTranscript(
      [callStarted(0, "c1", {}, "Task"), spawn(1, "c1", "t1"), answered(2, "c1"), callStarted(3, "c2", {}, "Task"), spawn(4, "c2", "t2")],
      true,
      new Set(["t1", "t2"]),
    );

    expect(subagentById.get("c1")?.background).toBe(true);
    expect(subagentById.get("c2")?.background).toBe(false);
  });

  /// The abandoned stand-in is a result too, and must not count: nothing
  /// answered, the child died.
  it("does not read an abandoned run as background", () => {
    const { subagentById, resultByCallId } = buildTranscript(
      [callStarted(0, "c1", {}, "Task"), spawn(1, "c1", "t1"), completed(2)],
      false,
    );

    expect(resultByCallId.get("c1")?.text).toMatch(ABANDONED);
    expect(subagentById.get("c1")?.background).toBe(false);
  });

  /// And with the task gone, the ordinary rule is back.
  it("is abandoned once the task drains", () => {
    const { resultByCallId } = buildTranscript(
      [callStarted(0, "c1", {}, "Task"), spawn(1, "c1", "t1"), completed(2)],
      false,
    );

    expect(resultByCallId.get("c1")?.text).toMatch(ABANDONED);
  });

  /// The notification a background task closes on dies with the child that
  /// would send it, so a run the harness has stopped naming is over however it
  /// went — otherwise the panel keeps it shimmering with a Stop button for the
  /// rest of the session.
  it("is done once the task drains, with or without a notification", () => {
    const answered = (seq: number, callId: string): AgentEvent =>
      event(seq, {
        type: "tool_call_completed",
        callId,
        result: {
          text: "Command running in background with ID: t1",
          isError: false,
          structured: null,
          exitCode: null,
          durationMs: null,
          images: [],
        },
      } as AgentEventPayload);

    const log = [callStarted(0, "c1", {}, "Task"), spawn(1, "c1", "t1"), answered(2, "c1")];

    expect(buildTranscript(log, true, new Set(["t1"])).subagentById.get("c1")?.done).toBe(false);
    expect(buildTranscript(log, true, new Set()).subagentById.get("c1")?.done).toBe(true);
  });

  /// fx reports nothing at all about a child: no events, no progress, and no
  /// handle a stop could name. Both readings that follow from that are made
  /// here rather than in the renderer, so both are pinned here.
  describe("a run from a harness that streams nothing", () => {
    const fx = (seq: number, payload: AgentEventPayload): AgentEvent => ({
      ...event(seq, payload),
      harness: "fx",
    });

    const fxCall = (seq: number, callId: string): AgentEvent =>
      fx(seq, {
        type: "tool_call_started",
        callId,
        name: "subagent",
        toolType: "subagent_spawn",
        input: { request: { action: "run", task: "Reply with exactly: hi" } },
        rawInput: null,
        title: null,
      } as AgentEventPayload);

    /// `agentId` is empty on the wire because fx publishes no handle, and the
    /// spawning call's id is what the envelope correlates on.
    const fxSpawn = (seq: number, callId: string): AgentEvent => ({
      ...fx(seq, {
        type: "subagent_started",
        agentId: "",
        label: "Subagent",
        description: "Reply with exactly: hi",
        prompt: null,
      } as AgentEventPayload),
      subagent: { id: callId, label: "Subagent" },
    });

    it("files the run against the call that spawned it", () => {
      const { subagentById, turns } = buildTranscript(
        [prompt(0, "go", false), fxCall(1, "c1"), fxSpawn(2, "c1"), completed(3)],
        false,
      );

      const run = subagentById.get("c1");
      expect(run?.description).toBe("Reply with exactly: hi");
      expect(run?.spawn?.payload.type).toBe("tool_call_started");
      // The lifecycle event belongs to the run, not to the conversation, so it
      // draws no row — the spawning call is the only thing in the turn.
      expect(turns[0].work).toHaveLength(1);
    });

    /// `inline` is what keeps the chat drawing the tool row. A row that only
    /// navigated would open a panel holding what the reader was already reading.
    it("is drawn inline, where a harness that streams the child's work is not", () => {
      const { subagentById } = buildTranscript([fxCall(0, "c1"), fxSpawn(1, "c1")], true);
      expect(subagentById.get("c1")?.inline).toBe(true);

      const claude = buildTranscript([callStarted(0, "c2", {}, "Task"), spawn(1, "c2", "t1")], true);
      expect(claude.subagentById.get("c2")?.inline).toBe(false);
    });

    /// An empty `agentId` is *no handle*, not a handle that has yet to arrive —
    /// filled with the call id it would read as stoppable and the panel would
    /// offer a button whose request fx could not take.
    it("names no task, so nothing offers to stop it", () => {
      const { subagentById } = buildTranscript([fxCall(0, "c1"), fxSpawn(1, "c1")], true);
      expect(subagentById.get("c1")?.taskId).toBeNull();
    });
  });

  /// Claude Code registers a foreground `Bash` as a task once it runs a few
  /// seconds. That is a command, not a subagent: one session read "47 done"
  /// where it had spawned one agent.
  describe("from a foreground command", () => {
    const bash = (seq: number, callId: string, input: Record<string, unknown> = {}): AgentEvent =>
      event(seq, { type: "tool_call_started", callId, name: "Bash", toolType: "shell", input, rawInput: null, title: null } as AgentEventPayload);
    const result = (seq: number, callId: string, structured: Record<string, unknown> | null = null): AgentEvent =>
      event(seq, {
        type: "tool_call_completed",
        callId,
        result: { text: "", isError: false, structured, exitCode: null, durationMs: null, images: [] },
      } as AgentEventPayload);

    it("is no run, and groups with the commands around it", () => {
      const log = [
        prompt(0, "go", false),
        bash(1, "b1"), spawn(2, "b1", "t1"), result(3, "b1"),
        bash(4, "b2"), result(5, "b2"),
        bash(6, "b3"), spawn(7, "b3", "t3"), result(8, "b3"),
        completed(9),
      ];
      const { subagents, subagentById, commandTaskIds, turns } = buildTranscript(log, false);

      expect(subagents).toHaveLength(0);
      expect(subagentById.size).toBe(0);
      expect(commandTaskIds).toEqual(new Set(["t1", "t3"]));
      const groups = turns[0].work.filter(isToolGroup);
      expect(groups).toHaveLength(1);
      expect(groups[0].calls).toHaveLength(3);
    });

    it("is no run while it is still running", () => {
      const { subagents, commandTaskIds } = buildTranscript(
        [bash(0, "b1"), spawn(1, "b1", "t1")], true, new Set(["t1"]));
      expect(subagents).toHaveLength(0);
      expect(commandTaskIds).toEqual(new Set(["t1"]));
    });

    it("is a run once the CLI moves it to the background", () => {
      const { subagentById, commandTaskIds } = buildTranscript(
        [bash(0, "b1"), spawn(1, "b1", "t1"), result(2, "b1", { backgroundTaskId: "t1" })], true, new Set(["t1"]));
      expect(subagentById.get("b1")?.background).toBe(true);
      expect(commandTaskIds.size).toBe(0);
    });

    it("leaves a command asked to run in the background a run", () => {
      const { subagentById } = buildTranscript(
        [bash(0, "b1", { run_in_background: true }), spawn(1, "b1", "t1")], true, new Set(["t1"]));
      expect(subagentById.has("b1")).toBe(true);
    });
  });
});

describe("a pending ask", () => {
  const ask = (seq: number, requestId: string) =>
    event(seq, { type: "permission_requested", requestId, toolName: "shell" } as AgentEventPayload);
  const decided = (seq: number, requestId: string) =>
    event(seq, { type: "permission_decided", requestId } as AgentEventPayload);
  const pending = (events: AgentEvent[]) =>
    buildTranscript(events, true).pendingAsks.map((a) => a.requestId);

  it("is retired by its decision", () => {
    expect(pending([ask(0, "a"), decided(1, "a"), ask(2, "b")])).toEqual(["b"]);
  });

  it("shows the saved question when its live card is answered or lost on restart", () => {
    const history = text(1, "Which shot?");
    const card = event(2, { type: "questions_asked", requestId: history.id, toolUseId: "item",
      replyAsMessage: true, questions: [] });
    const open = buildTranscript([history, card], true);
    expect(open.pendingAsks.map((ask) => ask.requestId)).toEqual([history.id]);
    expect(open.events).not.toContain(history);
    expect(buildTranscript([history, card, decided(3, history.id)]).events).toContain(history);
    expect(buildTranscript([history]).events).toContain(history);
  });

  // #301: a respawned Codex child numbered its requests from 0 again.
  it("is not retired by a decision made before it under the same id", () => {
    expect(pending([ask(0, "0"), decided(1, "0"), ask(2, "0")])).toEqual(["0"]);
  });
});

describe("drawsSameTurn", () => {
  const result = (seq: number, callId: string) =>
    event(seq, {
      type: "tool_call_completed",
      callId,
      result: { text: "ok", isError: false, structured: null, exitCode: 0, durationMs: null, images: [] },
    } as AgentEventPayload);

  const view = (events: AgentEvent[], index: number) => {
    const t = buildTranscript(events);
    return { ...t, turn: t.turns[index] };
  };

  const log = [prompt(1, "one", false), callStarted(2, "a"), result(3, "a"), completed(4)];

  it("holds for an old turn when a later one moves", () => {
    const next = [...log, prompt(5, "two", false), callStarted(6, "b")];
    expect(drawsSameTurn(view(log, 0), view(next, 0))).toBe(true);
  });

  it("breaks when a result lands for one of the turn's calls", () => {
    const open = [prompt(1, "one", false), callStarted(2, "a")];
    expect(drawsSameTurn(view(open, 0), view([...open, result(3, "a")], 0))).toBe(false);
  });
});

describe("segmentMedia", () => {
  function result(seq: number, callId: string, body: string, images: number): AgentEvent {
    return event(seq, {
      type: "tool_call_completed",
      callId,
      result: {
        text: body,
        isError: false,
        structured: null,
        exitCode: null,
        durationMs: null,
        images: Array.from({ length: images }, (_, i) => ({
          path: `/archived/${callId}-${i}.png`,
          url: null,
          mimeType: "image/png",
        })),
      },
    } as AgentEventPayload);
  }

  const video = "/Users/me/.carbon/browser/recordings/s1/flow.mp4";
  const stop = { command: 'carbon browser record stop "flow"' };

  /// A grouped run's results sit after the group in `work`, so the pictures of
  /// calls folded into one row must still be found.
  it("finds every picture, grouped calls included, and each recording once", () => {
    const { turns, resultByCallId } = buildTranscript(
      [
        prompt(0, "go", false),
        callStarted(1, "a"),
        result(2, "a", "", 1),
        callStarted(3, "b", stop),
        result(4, "b", `saved ${video}`, 2),
        text(5, `watch ${video}.`),
        text(6, "done"),
        completed(7, "done"),
      ],
      false,
    );
    const [seg] = segmentWork(turns[0]);
    const media = segmentMedia(seg.items, turns[0].finalText, resultByCallId);
    expect(media.map((m) => ("image" in m ? m.image.path : m.video))).toEqual([
      "/archived/a-0.png",
      video,
      "/archived/b-0.png",
      "/archived/b-1.png",
    ]);
  });

  const paths = (items: AgentEvent[]) => {
    const results = new Map(
      items.flatMap(({ payload }) => (payload.type === "tool_call_completed" ? [[payload.callId, payload.result]] : [])) as [string, ToolResult][],
    );
    return segmentMedia(items, null, results).map((m) => ("video" in m ? m.video : null));
  };

  /// A file that only mentions a recording path — this very test file, read
  /// back by an agent, or searched for the command — is not a recording.
  it("reads recordings out of record stop's output alone", () => {
    const fixture = `const video = "${video}"`;
    expect(paths([callStarted(1, "a", { file_path: "/x/transcript.test.ts" }), result(2, "a", fixture, 0)])).toEqual([]);
    expect(paths([callStarted(1, "a", { command: "rg -n 'carbon browser record stop' src" }), result(2, "a", fixture, 0)])).toEqual([]);
  });

  /// Codex wraps every command in its shell's `-lc '…'`.
  it("takes record stop wherever a shell runs it", () => {
    for (const command of [`/bin/zsh -lc 'carbon browser record stop flow'`, "cd /x && carbon browser record stop"]) {
      expect(paths([callStarted(1, "a", { command }), result(2, "a", `saved ${video}`, 0)])).toEqual([video]);
    }
  });

  /// A prompt sent mid-call can leave the result in a later segment, so it is
  /// read through the transcript's own map rather than out of `items`.
  it("finds a recording whose result landed after its segment", () => {
    const results = new Map([["a", (result(2, "a", `saved ${video}`, 0).payload as { result: ToolResult }).result]]);
    expect(segmentMedia([callStarted(1, "a", stop)], null, results)).toEqual([{ video }]);
  });

  /// The collapsed view already draws the final message, video and all.
  it("leaves the final message's recording to the final message", () => {
    const media = segmentMedia(
      [result(1, "a", `saved ${video}`, 0), text(2, `here: ${video}`)],
      `here: ${video}`,
      new Map(),
    );
    expect(media).toEqual([]);
  });

  it("finds a recording under any dev home", () => {
    const paths = [
      "/Users/me/.carbon-dev/browser/recordings/s1/a.mp4",
      "/Users/me/.carbon-worktrees/opal-plum/browser/recordings/s1/b.mp4",
    ];
    const items = paths.flatMap((path, i) => [callStarted(2 * i, `c${i}`, stop), result(2 * i + 1, `c${i}`, `saved ${path}`, 0)]);
    const results = new Map(
      items.flatMap(({ payload }) => (payload.type === "tool_call_completed" ? [[payload.callId, payload.result]] : [])) as [string, ToolResult][],
    );
    const media = segmentMedia(items, "done", results);
    expect(media.map((m) => ("video" in m ? m.video : null))).toEqual(paths);
  });

  /// The More tab's grid: the reader's own pictures too, newest first, each
  /// recording once, and nothing a subagent produced.
  it("sessionMedia lists the main thread's media newest first", () => {
    const attached = event(0, {
      type: "user_message",
      text: "look",
      images: [{ path: "/att/mine.png", url: null, mimeType: "image/png" }],
      issues: [],
      mcpServers: [],
      baseline: null,
      queued: false,
      from: null,
      cwd: null,
    });
    const fromSubagent = { ...result(3, "c", "", 1), subagent: { toolUseId: "t" } } as unknown as AgentEvent;
    const other = "/Users/me/.carbon/browser/recordings/s1/other.mp4";
    const media = sessionMedia([
      attached,
      callStarted(1, "a", stop),
      result(2, "a", `saved ${video}`, 1),
      callStarted(3, "b"),
      result(4, "b", `read ${other}`, 0),
      fromSubagent,
    ]);
    expect(media.map((m) => ["image" in m ? m.image.path : m.video, m.byYou])).toEqual([
      [video, false],
      ["/archived/a-0.png", false],
      ["/att/mine.png", true],
    ]);
  });
});

describe("incremental tool arguments", () => {
  it("replaces a call's arguments without mutating source events or adding rows", () => {
    const opened = callStarted(2, "edit", { path: "/a.txt" });
    const source = [prompt(1, "edit", false), opened, event(3, {
      type: "tool_call_updated", callId: "edit", input: { file_path: "/a.txt", old_string: "x", new_string: "y" },
    })];
    const transcript = buildTranscript(source, true);
    const call = transcript.events.find((e) => e.payload.type === "tool_call_started");
    expect(call?.payload.type === "tool_call_started" && call.payload.input).toEqual({ file_path: "/a.txt", old_string: "x", new_string: "y" });
    expect(opened.payload.type === "tool_call_started" && opened.payload.input).toEqual({ path: "/a.txt" });
    expect(transcript.turns[0].toolCalls).toBe(1);
    expect(transcript.events.some((e) => e.payload.type === "tool_call_updated")).toBe(false);
  });
});

describe("conversation checklists", () => {
  const report = (seq: number, status: "in_progress" | "completed", content = "Run checks") =>
    event(seq, { type: "task_list_updated", todos: [{ content, status }] });

  it("turns an assistant Markdown checklist into the same card and summary as a native report", () => {
    const message = { ...text(1, "I’ll track two checks here.\n\n- [ ] Verify the lock.\n- [ ] Test the preview."), harness: "codex" as const };
    const source = [prompt(0, "Fix the preview", false), message];
    const { turns, todos } = buildTranscript(source, true);
    expect(todos).toEqual([
      { content: "Verify the lock.", status: "pending" }, { content: "Test the preview.", status: "pending" },
    ]);
    expect(turns[0].work).toMatchObject([
      { payload: { type: "assistant_text", text: "I’ll track two checks here." } },
      { payload: { type: "task_list_updated", todos } },
    ]);
    const update = "- [X] Verify the lock.\n- [ ] Test the preview.\n\nThe lock is verified.";
    const replay = buildTranscript([...source, text(2, update), completed(3, update)]);
    expect(replay.todos?.map(item => item.status)).toEqual(["completed", "pending"]);
    expect(replay.turns[0].work).toMatchObject([
      { id: "e-1" }, { id: "e-1/tasks", payload: { todos: replay.todos } },
      { payload: { type: "assistant_text", text: "The lock is verified." } },
    ]);
    expect(replay.turns[0].finalText).toBe("The lock is verified.");
  });

  it("keeps a native task’s ID and running status through a Markdown update", () => {
    const start = event(0, { type: "tool_call_started", name: "todo_write", callId: "a", toolType: "other",
      title: null, rawInput: null, input: { todos: [{ id: "1", content: "Run tests", status: "in_progress" }] } });
    const markdown = text(1, "- [ ] Run tests");
    const merge = event(2, { type: "tool_call_started", name: "todo_write", callId: "b", toolType: "other",
      title: null, rawInput: null, input: { merge: true, todos: [{ id: "1", status: "completed" }] } });
    expect(buildTranscript([start, markdown]).todos).toEqual([{ id: "1", content: "Run tests", status: "in_progress" }]);
    expect(buildTranscript([start, markdown, merge]).todos).toEqual([{ id: "1", content: "Run tests", status: "completed" }]);
    expect(buildTranscript([markdown, merge]).needsEarlierTasks).toBe(true);
  });

  it("shows a checklist-only final answer once", () => {
    const answer = "- [x] Run checks";
    const turn = buildTranscript([text(0, "Checking"), text(1, answer), completed(2, answer)]).turns[0];
    expect(turn.finalText).toBeFalsy();
    expect(segmentWork(turn).map(s => eventOf(s.trailing)?.payload.type)).toEqual(["assistant_text", "task_list_updated", undefined]);
  });

  it("keeps examples, ordinary bullets, user checklists and child checklists out of session tasks", () => {
    const example = ["```md", "- [ ] Example", "```", "", "> - [x] Quoted", "", "- An ordinary bullet"].join("\n");
    const { todos, turns } = buildTranscript([prompt(0, "- [ ] From the user", false), text(1, example),
      { ...text(2, "- [ ] Child only"), subagent: { id: "child", label: null } }]);
    expect(todos).toBeNull();
    expect(turns[0].work).toMatchObject([{ payload: { text: example } }]);
  });

  it("updates the original row across turns and preserves it through collapse and replay", () => {
    const events = [prompt(0, "start", false), text(1, "Checking"), report(2, "in_progress"),
      callStarted(3, "run"), completed(4), prompt(5, "continue", false), report(6, "completed")];
    const firstCard = (log: AgentEvent[]) => eventOf(segmentWork(buildTranscript(log).turns[0])
      .find((s) => eventOf(s.trailing)?.payload.type === "task_list_updated")?.trailing);
    expect(firstCard(events.slice(0, 3))?.id).toBe("e-2");
    expect(firstCard(JSON.parse(JSON.stringify(events)))).toMatchObject({
      id: "e-2", payload: { todos: [{ content: "Run checks", status: "completed" }] },
    });
    expect(buildTranscript(events).turns[1].rows).toBe(0);
    const newPlan = buildTranscript([...events, report(7, "in_progress", "Ship")]);
    expect(eventOf(segmentWork(newPlan.turns[1])[0].trailing)?.id).toBe("e-7");
  });

  it("keeps the finished card when the next turn starts a plan with the same step", () => {
    const { turns } = buildTranscript([report(0, "completed"), completed(1), prompt(2, "Run again", false),
      report(3, "in_progress"), report(4, "completed")]);
    const cards = turns.map((turn) => eventOf(segmentWork(turn)[0].trailing));
    expect(cards.map((card) => card?.id)).toEqual(["e-0", "e-3"]);
    expect(cards[0]?.payload).toMatchObject({ todos: [{ status: "completed" }] });
  });

  it("locates the final answer when a checklist and more work follow it", () => {
    const { turns } = buildTranscript([callStarted(0, "a"), text(1, "What I found"),
      report(2, "in_progress"), callStarted(3, "b"), completed(4)]);
    const segments = segmentWork(turns[0]);
    expect(turns[0].rows).toBe(2);
    expect(turns[0].finalText).toBe("What I found");
    expect(segments).toHaveLength(3);
    expect(hasFinalMessage(segments, turns[0].finalText!)).toBe(true);
    expect(hasFinalMessage(segments, "A separate answer")).toBe(false);
  });

  it("folds a fallback tool call and the confirmed report into one card", () => {
    const start = event(0, {
      type: "tool_call_started", callId: "c", name: "mcp__carbon_progress__update_checklist",
      input: { todos: [{ content: "Run checks", status: "in_progress" }] },
      rawInput: null, title: null, toolType: "mcp",
    });
    const { turns, todos } = buildTranscript([start, report(1, "completed"),
      event(2, { type: "task_list_updated", todos: [] })]);
    expect(todos).toBeNull();
    expect(turns[0].work).toMatchObject([{ id: "e-0", payload: { todos: [{ status: "completed" }] } }]);
  });

  it("removes a cleared checklist and ignores a child's unrelated report", () => {
    const child = { ...report(1, "in_progress"), subagent: { id: "child", label: null } };
    const { turns, todos } = buildTranscript([report(0, "in_progress"), child, event(2, { type: "task_list_updated", todos: [] })]);
    expect(todos).toBeNull();
    expect(turns.flatMap(t => t.work)).toHaveLength(0);
  });
});

describe("browser and canvas cards", () => {
  const shell = (seq: number, callId: string, command: string, description?: string) =>
    event(seq, {
      type: "tool_call_started",
      callId,
      name: "Bash",
      toolType: "shell",
      input: description ? { command, description } : { command },
      rawInput: null,
      title: null,
    } as AgentEventPayload);
  const answered = (seq: number, callId: string, surface?: ToolResult["surface"]) =>
    event(seq, {
      type: "tool_call_completed",
      callId,
      result: { text: "", isError: false, structured: null, exitCode: 0, durationMs: null, images: [], surface },
    } as AgentEventPayload);
  const frame = (path: string) => ({ kind: "browser" as const, frame: path, url: "https://x.dev/", title: "X" });

  /// The same table `runs` in surfaces.rs reads, so the card and the stamp
  /// can never disagree on a command.
  it("reads the commands that drive a surface and not the ones that quote it", () => {
    const table = JSON.parse(readFileSync(new URL("../../src-tauri/src/fixtures/surface_commands.json", import.meta.url), "utf8")) as Record<"browser" | "canvas" | "none", string[]>;
    const kind = (command: string) => surfaceKind(shell(0, "a", command));
    for (const command of table.browser) expect(kind(command), command).toBe("browser");
    for (const command of table.canvas) expect(kind(command), command).toBe("canvas");
    for (const command of table.none) expect(kind(command), command).toBeNull();
    expect(surfaceKind(callStarted(0, "a", { command: "carbon browser open x" }))).toBeNull();
  });

  it("groups a run of browser steps into one card, from a single step up", () => {
    const one = buildTranscript([prompt(0, "go", false), shell(1, "a", "carbon browser open https://x.dev")]);
    expect(one.turns[0].work).toMatchObject([{ kind: "tool_group", surface: "browser", name: "Bash" }]);

    const { turns } = buildTranscript([
      prompt(0, "go", false),
      shell(1, "a", "carbon browser open https://x.dev"), answered(2, "a", frame("/f1.jpg")),
      shell(3, "b", "carbon browser click @e1"), answered(4, "b", frame("/f2.jpg")),
      shell(5, "c", "ls"), answered(6, "c"),
      shell(7, "d", "carbon canvas layer ls"), answered(8, "d"),
    ]);
    const groups = turns[0].work.filter(isToolGroup);
    expect(groups.map((g) => [g.surface, g.calls.length])).toEqual([["browser", 2], ["canvas", 1]]);
  });

  it("draws one browser card for the turn, at its first step", () => {
    const { turns } = buildTranscript([
      prompt(0, "go", false),
      shell(1, "a", "carbon browser open https://x.dev"), answered(2, "a", frame("/f1.jpg")),
      text(3, "Reading it"),
      shell(4, "b", "carbon browser text"), answered(5, "b", frame("/f1.jpg")),
      shell(6, "x", "ls"), answered(7, "x"),
      shell(8, "c", "carbon browser click @e1"), answered(9, "c", frame("/f2.jpg")),
      shell(10, "y", "pwd"), answered(11, "y"),
    ]);
    const { work } = turns[0];
    const groups = work.filter(isToolGroup);
    // The step between `ls` and `pwd` is in the card, so the two still group.
    expect(groups.map((g) => [g.surface, g.calls.length])).toEqual([["browser", 3], [null, 2]]);
    expect(work.findIndex(isToolGroup)).toBe(0);
    expect(newestRow(work)).toBe(groups[1]);
    expect(newestRow(work.filter((item) => item !== groups[1]))).toBe(groups[0]);

    const next = buildTranscript([
      prompt(0, "go", false),
      shell(1, "a", "carbon browser open https://x.dev"), answered(2, "a"),
      completed(3, "Done"),
      prompt(4, "again", false),
      shell(5, "b", "carbon browser reload"),
    ]);
    expect(next.turns.map((t) => t.work.filter(isToolGroup).length)).toEqual([1, 1]);
  });

  it("draws a card per canvas, and takes an unanswered command for the last one", () => {
    const board = (name: string) => ({ kind: "canvas" as const, canvas: { project: "/p", folder: "", name, archived: false } });
    const { turns } = buildTranscript([
      prompt(0, "go", false),
      shell(1, "a", "carbon canvas layer ls"), answered(2, "a"),
      shell(3, "b", "carbon canvas layer ls"), answered(4, "b", board("Poster")),
      text(5, "Now the other"),
      shell(6, "c", "carbon canvas layer ls"), answered(7, "c", board("Logo")),
      shell(8, "d", "carbon canvas layer ls"), answered(9, "d", board("Poster")),
      shell(10, "e", "carbon canvas layer ls"),
    ]);
    const ids = turns[0].work.filter(isToolGroup).map((g) =>
      g.calls.map((c) => (c.payload.type === "tool_call_started" ? c.payload.callId : "")).join(""));
    expect(ids).toEqual(["abde", "c"]);
  });

  it("places an unanswered canvas command by the name it carries", () => {
    const board = (name: string) => ({ kind: "canvas" as const, canvas: { project: "/p", folder: "", name, archived: false } });
    const before = [
      prompt(0, "go", false),
      shell(1, "a", "carbon canvas --canvas Poster layer ls"), answered(2, "a", board("Poster")),
      shell(3, "b", 'carbon canvas create "Logo mark"'),
      shell(4, "c", "carbon canvas --project /p --canvas 'Logo mark' layer ls"),
    ];
    const shape = (events: typeof before) =>
      buildTranscript(events).turns[0].work.filter(isToolGroup).map((g) => g.calls.length);
    expect(shape(before)).toEqual([1, 2]);
    expect(shape([...before, answered(5, "b", board("Logo mark"))])).toEqual([1, 2]);
  });

  it("starts the cards over at a queued prompt", () => {
    const { turns } = buildTranscript([
      prompt(0, "go", false),
      shell(1, "a", "carbon browser open https://x.dev"), answered(2, "a"),
      prompt(3, "now settings", true),
      shell(4, "b", "carbon browser click @e1"),
    ]);
    const kinds = turns[0].work.filter(rendersRow).map((item) => (isToolGroup(item) ? "card" : item.payload.type));
    expect(kinds).toEqual(["card", "user_message", "card"]);
  });

  it("keeps the card on screen when the turn folds", () => {
    const { turns } = buildTranscript([
      prompt(0, "go", false),
      shell(1, "x", "ls"), answered(2, "x"),
      shell(3, "y", "pwd"), answered(4, "y"),
      text(5, "Opening it"),
      shell(6, "a", "carbon browser open https://x.dev"), answered(7, "a", frame("/f.jpg")),
      text(8, "Done"),
      completed(9, "Done"),
    ]);
    const segments = segmentWork(turns[0]);
    expect(eventOf(segments[0].trailing)?.id).toBe("e-5");
    const card = segments[1].trailing as ToolGroup;
    expect(card.surface).toBe("browser");
    expect(segments[0].toolCalls).toBe(2);
    expect(turns[0].rows).toBe(1);
  });

  it("titles the card with the newest step and pictures the newest frame", () => {
    const calls = [
      shell(1, "a", "carbon browser open https://x.dev", "Open the dashboard"),
      shell(3, "b", "carbon browser click @e4"),
    ];
    const results = new Map<string, ToolResult>([
      ["a", (answered(2, "a", frame("/f1.jpg")).payload as { result: ToolResult }).result],
    ]);
    const live = surfaceView("browser", calls, results);
    expect(live).toMatchObject({ title: "Clicking", pending: true, frame: { path: "/f1.jpg" }, steps: 2 });

    results.set("b", (answered(4, "b", frame("/f2.jpg")).payload as { result: ToolResult }).result);
    const done = surfaceView("browser", [calls[1], calls[0]], results);
    expect(done).toMatchObject({ title: "Open the dashboard", pending: false, frame: { path: "/f1.jpg" } });

    const tab = surfaceView("browser", [shell(1, "t", "carbon browser tab new https://y.dev")], new Map());
    expect(tab.title).toBe("Opening a tab");
  });

  /// The thumbnail caches its read on the canvas and this key, so two cards
  /// with one command each must not share a key and draw each other's read.
  it("keys each canvas card's picture apart", () => {
    const board = { kind: "canvas" as const, canvas: { project: "/p", folder: "", name: "Poster", archived: false } };
    const at = (seq: number, callId: string, ts: string) => ({ ...shell(seq, callId, "carbon canvas layer ls"), ts });
    const results = new Map<string, ToolResult>([
      ["a", (answered(2, "a", board).payload as { result: ToolResult }).result],
      ["b", (answered(4, "b", board).payload as { result: ToolResult }).result],
    ]);
    const first = surfaceView("canvas", [at(1, "a", "2026-12-05T10:00:00Z")], results);
    const second = surfaceView("canvas", [at(3, "b", "2026-12-05T11:00:00Z")], results);
    expect(first.revision).not.toBe(second.revision);
    expect(surfaceView("canvas", [at(1, "a", "")], results).revision).toBe(1);
  });

  /// The card keeps its steps behind a toggle, so a recording stopped inside
  /// it is drawn under the folded summary, as a Bash row's was.
  it("draws a recording stopped inside a card when the turn folds", () => {
    const video = "/Users/me/.carbon/browser/recordings/s1/flow.mp4";
    const { turns, resultByCallId } = buildTranscript(
      [
        prompt(0, "go", false),
        shell(1, "x", "ls"), answered(2, "x"),
        shell(3, "y", "pwd"), answered(4, "y"),
        shell(5, "r", 'carbon browser record stop "flow"'),
        event(6, {
          type: "tool_call_completed",
          callId: "r",
          result: { text: `saved ${video}`, isError: false, structured: null, exitCode: 0, durationMs: null, images: [] },
        } as AgentEventPayload),
        text(7, "Done"),
        completed(8, "Done"),
      ],
      false,
    );
    const [seg] = segmentWork(turns[0]);
    expect((seg.trailing as ToolGroup).surface).toBe("browser");
    expect(foldedMedia(seg, turns[0].finalText, resultByCallId)).toEqual([{ video }]);
  });
});

describe("messageView", () => {
  function result(seq: number, callId: string, body = "", images = 0, isError = false): AgentEvent {
    return event(seq, {
      type: "tool_call_completed",
      callId,
      result: {
        text: body,
        isError,
        structured: null,
        exitCode: null,
        durationMs: null,
        images: Array.from({ length: images }, (_, i) => ({
          path: `/archived/${callId}-${i}.png`,
          url: null,
          mimeType: "image/png",
        })),
      },
    } as AgentEventPayload);
  }

  /// Each row as one readable string, so a test states the whole turn at once.
  function rows(log: AgentEvent[], live = false, turn = 0): string[] {
    const { turns, resultByCallId } = buildTranscript(log, live);
    return messageView(turns[turn], resultByCallId).map((item) => {
      switch (item.kind) {
        case "prompt":
          return `prompt ${item.event.payload.type === "user_message" ? item.event.payload.text : ""}`;
        case "text":
          return `text ${item.text}`;
        case "event":
          return `event ${item.event.payload.type}`;
        case "generation":
          return `generation ${item.callId}`;
        case "media":
          return `media ${item.media.map((m) => ("image" in m ? m.image.path : m.video)).join(" ")}`;
      }
    });
  }

  const video = "/Users/me/.carbon/browser/recordings/s1/flow.mp4";
  const stop = { command: 'carbon browser record stop "flow"' };

  it("drops every tool call and keeps each message in its place", () => {
    const log = [
      prompt(0, "go", false),
      text(1, "Looking first."),
      callStarted(2, "a", { command: "ls" }),
      result(3, "a"),
      callStarted(4, "b", { command: "pwd" }),
      result(5, "b"),
      callStarted(6, "c", { command: "date" }),
      result(7, "c"),
      text(8, "Halfway there."),
      callStarted(9, "d", { file_path: "/x" }, "Read"),
      result(10, "d"),
      text(11, "Done."),
      completed(12, "Done."),
    ];
    expect(rows(log)).toEqual(["prompt go", "text Looking first.", "text Halfway there.", "text Done."]);
  });

  it("keeps progress messages while the turn still runs", () => {
    const log = [
      prompt(0, "go", false),
      text(1, "Starting."),
      callStarted(2, "a"),
      result(3, "a"),
      text(4, "Still going."),
      callStarted(5, "b"),
    ];
    expect(rows(log, true)).toEqual(["prompt go", "text Starting.", "text Still going."]);
  });

  it("keeps pictures and recordings where the tools made them", () => {
    const log = [
      prompt(0, "go", false),
      callStarted(1, "a"),
      result(2, "a", "", 1),
      callStarted(3, "b"),
      result(4, "b", "", 1),
      text(5, "Two screenshots."),
      callStarted(6, "c", stop),
      result(7, "c", `saved ${video}`),
      text(8, "All done."),
      completed(9, "All done."),
    ];
    expect(rows(log)).toEqual([
      "prompt go",
      "media /archived/a-0.png /archived/b-0.png",
      "text Two screenshots.",
      `media ${video}`,
      "text All done.",
    ]);
  });

  /// The message plays a recording it names itself, with Save to Spaces.
  it("leaves a recording a message names to that message", () => {
    const log = [
      prompt(0, "go", false),
      callStarted(1, "c", stop),
      result(2, "c", `saved ${video}`),
      text(3, `Here it is: ${video}`),
      completed(4, `Here it is: ${video}`),
    ];
    expect(rows(log)).toEqual(["prompt go", `text Here it is: ${video}`]);
  });

  it("draws a generated image, and its placeholder while it runs, but not a failed one", () => {
    const gen = (seq: number, callId: string) => callStarted(seq, callId, { prompt: "a cat" }, "generate_image");
    expect(rows([prompt(0, "go", false), gen(1, "g"), result(2, "g", "", 1), text(3, "Here."), completed(4, "Here.")]))
      .toEqual(["prompt go", "generation g", "text Here."]);
    expect(rows([prompt(0, "go", false), gen(1, "g")], true)).toEqual(["prompt go", "generation g"]);
    expect(rows([prompt(0, "go", false), gen(1, "g"), result(2, "g", "refused", 0, true), completed(3)])).toEqual(["prompt go"]);
  });

  it("drops reasoning, the checklist and tool refusals but keeps errors, notices and queued prompts", () => {
    const log = [
      prompt(0, "go", false),
      event(1, { type: "reasoning", block: null, text: "Let me think", encrypted: false } as AgentEventPayload),
      event(2, { type: "task_list_updated", todos: [{ content: "one", status: "pending" }] } as AgentEventPayload),
      event(3, { type: "permission_denied", message: "Permission to run rm denied" } as AgentEventPayload),
      event(4, { type: "notice", text: "Heads up" } as AgentEventPayload),
      prompt(5, "also this", true),
      event(6, { type: "error", message: "Boom" } as AgentEventPayload),
      text(7, "Answered both."),
      completed(8, "Answered both."),
    ];
    expect(rows(log)).toEqual(["prompt go", "event notice", "event user_message", "event error", "text Answered both."]);
  });

  /// Sent at every agent start, so an always-on chat would repeat them; an
  /// MCP server that stopped mid-session, and any other notice, still shows.
  it("hides the MCP sign-in and connection notices and nothing else", () => {
    const notice = (seq: number, text: string) => event(seq, { type: "notice", text, model: null } as AgentEventPayload);
    const log = [
      prompt(0, "go", false),
      notice(1, "MCP server ‘notion’: Sign in to this server in Settings → MCP."),
      notice(2, "MCP server ‘excalidraw’: Connection failed. Check Settings → MCP, then start a new session."),
      notice(3, "MCP server ‘figma’: Sign in to this server in Settings → MCP."),
      notice(4, "MCP server ‘linear’ stopped. Start a new session to reconnect."),
      event(5, { type: "error", message: "Boom" } as AgentEventPayload),
      notice(6, "The model refused this request."),
      text(7, "Hi."),
      completed(8, "Hi."),
    ];
    const { turns, resultByCallId } = buildTranscript(log, false);
    expect(messageView(turns[0], resultByCallId).flatMap((item) =>
      item.kind === "event" && item.event.payload.type === "notice" ? [item.event.payload.text] : item.kind === "event" ? [item.event.payload.type] : [],
    )).toEqual([
      "MCP server ‘linear’ stopped. Start a new session to reconnect.",
      "error",
      "The model refused this request.",
    ]);
    // The thread still shows every notice, even with work folded.
    const notices = turns[0].work.filter((item) => !isToolGroup(item) && item.payload.type === "notice");
    expect(notices).toHaveLength(5);
    expect(segmentWork(turns[0]).map(s => s.trailing).filter(t => eventOf(t)?.payload.type === "notice")).toEqual(notices);
  });

  it("ends a failed turn on the red row, without the text it repeats", () => {
    const log = [prompt(0, "go", false), callStarted(1, "a"), result(2, "a"), text(3, "Not logged in"), failed(4, "Not logged in")];
    expect(rows(log)).toEqual(["prompt go", "event turn_completed"]);
  });

  it("still ends on the last words when the log holds no message for them", () => {
    const reply = text(1, "Starting.");
    const finish = completed(4, "Finished.");
    const log = [prompt(0, "go", false), reply, callStarted(2, "a"), result(3, "a"), finish];
    expect(rows(log)).toEqual(["prompt go", "text Starting.", "text Finished."]);
    const { turns, resultByCallId } = buildTranscript(log, false);
    const messageIds = messageView(turns[0], resultByCallId).flatMap((item) => item.kind === "text" ? [item.messageId] : []);
    expect(messageIds).toEqual([reply.id, finish.id]);
  });

  /// `Chat` drops such a turn rather than drawing an empty wrapper with a gap.
  it("draws nothing for a turn that only ran tools", () => {
    expect(rows([callStarted(1, "a"), result(2, "a"), completed(3)])).toEqual([]);
  });

  /// Cards draw below the turns from `pendingAsks`, whatever the view.
  it("leaves open asks to the cards", () => {
    const log = [
      prompt(0, "go", false),
      text(1, "Need to write."),
      callStarted(2, "w", { file_path: "/x" }, "Write"),
      event(3, { type: "permission_requested", requestId: "r1", toolName: "Write" } as AgentEventPayload),
    ];
    const { pendingAsks } = buildTranscript(log, true);
    expect(pendingAsks.map((ask) => ask.requestId)).toEqual(["r1"]);
    expect(rows(log, true)).toEqual(["prompt go", "text Need to write."]);
  });

  /// What the server writes for each prompt it relays (#283): every one carries
  /// `from`, which a prompt typed in the app never does.
  function relayed(seq: number, text: string, title: string, queued = false): AgentEvent {
    return event(seq, {
      type: "user_message",
      text,
      images: [],
      issues: [],
      mcpServers: [],
      baseline: null,
      queued,
      from: { sessionId: "sender", title, machine: null },
      cwd: null,
    });
  }

  const greeting = "Read ATOM.md and AGENTS.md in your folder. Greet the user in one line and ask what they want you to do.";
  const fromSession = '[message from the Carbon session "Scout" (sender)]\n\nThe review is done.';
  const taskResult = '[message from the Carbon session "Task t1" (sender)]\n\nDelegated task t1 completed. This is an immutable result; later child work has a separate identity.\n{}';
  const routine = "[Routine: Briefing]\n\nSummarize the inbox.";

  it("hides every prompt the user did not type and keeps the replies in order", () => {
    const log = [
      relayed(0, greeting, "Carbon"),
      text(1, "Hi, I'm Scout. What should I do?"),
      completed(2, "Hi, I'm Scout. What should I do?"),
      prompt(3, "Watch the inbox.", false),
      text(4, "Will do."),
      completed(5, "Will do."),
      relayed(6, fromSession, "Scout"),
      text(7, "Thanks, noted."),
      completed(8, "Thanks, noted."),
      relayed(9, taskResult, "Task t1"),
      callStarted(10, "a"),
      result(11, "a"),
      text(12, "The task finished cleanly."),
      completed(13, "The task finished cleanly."),
      relayed(14, routine, "Routine: Briefing"),
      text(15, "Two new messages."),
      completed(16, "Two new messages."),
    ];
    const { turns } = buildTranscript(log, false);
    expect(turns.map((_, i) => rows(log, false, i))).toEqual([
      ["text Hi, I'm Scout. What should I do?"],
      ["prompt Watch the inbox.", "text Will do."],
      ["text Thanks, noted."],
      ["text The task finished cleanly."],
      ["text Two new messages."],
    ]);
  });

  /// `Chat` drops a turn that draws nothing, so no empty wrapper, gap or date.
  it("draws nothing for a relayed prompt the agent answered with tools alone", () => {
    expect(rows([relayed(0, routine, "Routine: Briefing"), callStarted(1, "a"), result(2, "a"), completed(3)])).toEqual([]);
  });

  it("hides a relayed prompt queued into a turn but keeps one the user queued", () => {
    const log = [
      prompt(0, "go", false),
      text(1, "Working."),
      relayed(2, fromSession, "Scout", true),
      prompt(3, "and this too", true),
      text(4, "Both handled."),
      completed(5, "Both handled."),
    ];
    const { turns, resultByCallId } = buildTranscript(log, false);
    expect(rows(log)).toEqual(["prompt go", "text Working.", "event user_message", "text Both handled."]);
    const queued = messageView(turns[0], resultByCallId).flatMap((item) => (item.kind === "event" ? [item.event.id] : []));
    expect(queued).toEqual([log[3].id]);
  });

  /// Only the field decides: the user typing a routine's wording is still the user.
  it("keeps a typed prompt whatever it says, attachments included", () => {
    const typed = prompt(0, routine, false);
    if (typed.payload.type === "user_message") typed.payload.images = [{ path: "/a/shot.png", url: null, mimeType: "image/png" }];
    const log = [typed, text(1, "Sure."), completed(2, "Sure.")];
    const { turns, resultByCallId } = buildTranscript(log, false);
    const [first] = messageView(turns[0], resultByCallId);
    expect(first.kind === "prompt" && first.event).toBe(typed);
    expect(rows(log)).toEqual([`prompt ${routine}`, "text Sure."]);
  });

  /// The card draws below the turns from `pendingAsks`, so hiding the prompt
  /// that led to it leaves it alone.
  it("keeps an approval asked while answering a relayed prompt", () => {
    const log = [
      relayed(0, fromSession, "Scout"),
      text(1, "Writing the note."),
      callStarted(2, "w", { file_path: "/x" }, "Write"),
      event(3, { type: "permission_requested", requestId: "r1", toolName: "Write" } as AgentEventPayload),
    ];
    expect(buildTranscript(log, true).pendingAsks.map((ask) => ask.requestId)).toEqual(["r1"]);
    expect(rows(log, true)).toEqual(["text Writing the note."]);
  });

  /// Task chats draw from the turns, not from this view, and keep every prompt.
  it("leaves relayed prompts in the turns the task view draws", () => {
    const log = [
      relayed(0, routine, "Routine: Briefing"),
      text(1, "Working."),
      relayed(2, fromSession, "Scout", true),
      text(3, "Done."),
      completed(4, "Done."),
    ];
    const { turns } = buildTranscript(log, false);
    expect(turns).toHaveLength(1);
    expect(turns[0].prompt).toBe(log[0]);
    expect(turns[0].work.filter((item) => !isToolGroup(item) && item.payload.type === "user_message")).toEqual([log[2]]);
  });

  /// The task view reads the same turns, so this view must leave them as built.
  it("leaves the turn the task view draws untouched", () => {
    const log = [
      prompt(0, "go", false),
      text(1, "Looking."),
      callStarted(2, "a"),
      result(3, "a", "", 1),
      callStarted(4, "b"),
      result(5, "b", "", 1),
      text(6, "Done."),
      completed(7, "Done."),
    ];
    const { turns, resultByCallId } = buildTranscript(log, false);
    const before = JSON.stringify({ turns, segments: segmentWork(turns[0]) });
    messageView(turns[0], resultByCallId);
    expect(JSON.stringify({ turns, segments: segmentWork(turns[0]) })).toEqual(before);
    expect(turns[0].work.some(isToolGroup)).toBe(false);
    expect(segmentWork(turns[0]).map(s => s.toolCalls)).toEqual([0, 2, 0]);
  });
});

describe("worktree setup rows", () => {
  function setup(seq: number, runId: string, state: "running" | "done" | "failed"): AgentEvent {
    return event(seq, {
      type: "worktree_setup",
      runId,
      step: "setup",
      state,
      command: "pnpm install",
      copied: [],
      tail: state === "running" ? [] : ["installed"],
      logPath: "/tmp/setup.log",
      exitCode: state === "running" ? null : 0,
      error: null,
    });
  }

  it("draws one row per run, where it started, in its newest state", () => {
    const { events } = buildTranscript([
      prompt(1, "go", false),
      setup(2, "a", "running"),
      text(3, "working"),
      setup(4, "a", "done"),
      setup(5, "b", "running"),
    ]);
    const rows = events.filter((e) => e.payload.type === "worktree_setup");
    expect(rows.map((e) => [e.seq, e.payload.type === "worktree_setup" && e.payload.state])).toEqual([
      [2, "done"],
      [5, "running"],
    ]);
    expect(rendersRow(rows[0])).toBe(true);
  });
});

describe("turnStartedAt", () => {
  const at = (e: AgentEvent, ts: string) => ({ ...e, ts });
  const started = (seq: number) => event(seq, { type: "turn_started" } as AgentEventPayload);
  const notice = (seq: number) => event(seq, { type: "background_tasks_changed", tasks: [] } as unknown as AgentEventPayload);

  it("counts from the prompt", () => {
    const turns = buildTranscript([
      at(prompt(0, "go", false), "2026-08-13T10:00:00Z"),
      at(started(1), "2026-08-13T10:00:08Z"),
    ], true).turns;
    expect(turnStartedAt(turns[0])).toBe("2026-08-13T10:00:00Z");
  });

  it("keeps the first prompt's start past a queued one", () => {
    const turns = buildTranscript([
      at(prompt(0, "go", false), "2026-08-13T10:00:00Z"),
      at(prompt(1, "and this", true), "2026-08-13T10:01:00Z"),
    ], true).turns;
    expect(turns).toHaveLength(1);
    expect(turnStartedAt(turns[0])).toBe("2026-08-13T10:00:00Z");
  });

  // A task notification opens a turn with no prompt, and background events can
  // land after the last turn closed and before it opens.
  it("counts a promptless turn from its turn_started, not what came before it", () => {
    const turns = buildTranscript([
      at(prompt(0, "go", false), "2026-08-13T10:00:00Z"),
      at(completed(1), "2026-08-13T10:00:30Z"),
      at(notice(2), "2026-08-13T10:02:00Z"),
      at(started(3), "2026-08-13T10:05:00Z"),
    ], true).turns;
    expect(turns).toHaveLength(2);
    expect(turnStartedAt(turns[1])).toBe("2026-08-13T10:05:00Z");
  });

  it("falls back to the first stamped event", () => {
    const turns = buildTranscript([at(notice(0), ""), at(notice(1), "2026-08-13T10:02:00Z")], true).turns;
    expect(turnStartedAt(turns[0])).toBe("2026-08-13T10:02:00Z");
  });
});
