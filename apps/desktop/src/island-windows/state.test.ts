import { describe, expect, it } from "vitest";
import type { AgentEvent } from "@/types/events";
import { mergeEvents, replaceLive, updateAsks } from "./state";

const event = (id: string, sessionId: string, seq: number, payload: AgentEvent["payload"]) => ({
  id, sessionId, seq, payload, harness: "codex", ts: "", turnId: null, subagent: null,
}) as AgentEvent;
const ask = (id: string, session = "session") => event(id, session, 1, {
  type: "questions_asked", requestId: id, questions: [], toolUseId: id,
});

describe("Windows Island reconnects", () => {
  it("keeps independent approvals across servers and sessions", () => {
    let rows = updateAsks([], "local", ask("same"));
    rows = updateAsks(rows, "remote", ask("same"));
    rows = updateAsks(rows, "local", ask("same", "other"));
    rows = updateAsks(rows, "local", event("decision", "session", 2, {
      type: "permission_decided", requestId: "same", toolUseId: "same", behavior: "allow", label: "Allow", automatic: false,
    }));
    expect(rows.map(row => [row.server, row.event.sessionId])).toEqual([["remote", "session"], ["local", "other"]]);
    expect(replaceLive(rows, "remote", { asks: [] })).toHaveLength(1);
  });

  it("merges a transcript page with events arriving while it loaded, ordered by sequence", () => {
    const a = event("a", "session", 1, { type: "assistant_text", block: null, text: "first" });
    const b = event("b", "session", 2, { type: "assistant_text", block: null, text: "second" });
    expect(mergeEvents([b], [a, b]).map(row => row.id)).toEqual(["a", "b"]);
  });
});
