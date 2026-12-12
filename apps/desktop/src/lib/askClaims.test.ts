import { describe, expect, it, vi } from "vitest";

import { answerOnce, askClaimed, askClosed, deliverAnswer } from "@/lib/askClaims";

// Each test takes its own request id: the claim set is module-level by design.
let n = 0;
const fresh = () => `req-${++n}`;

describe("answerOnce", () => {
  it("sends the first answer and claims the ask", async () => {
    const id = fresh();
    const send = vi.fn().mockResolvedValue(undefined);
    expect(await answerOnce("task", id, send)).toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
    expect(askClaimed("task", id)).toBe(true);
  });

  it("sends once when both copies answer at the same moment", async () => {
    const id = fresh();
    let release!: () => void;
    const send = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    const fromAtom = answerOnce("task", id, send);
    const fromTask = answerOnce("task", id, send);
    release();
    expect(await Promise.all([fromAtom, fromTask])).toEqual(["sent", "duplicate"]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("drops a later answer to an ask already answered", async () => {
    const id = fresh();
    const send = vi.fn().mockResolvedValue(undefined);
    await answerOnce("task", id, send);
    expect(await answerOnce("task", id, send)).toBe("duplicate");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("keys on the session, so the same request id elsewhere is its own ask", async () => {
    const id = fresh();
    const send = vi.fn().mockResolvedValue(undefined);
    await answerOnce("task", id, send);
    expect(await answerOnce("other", id, send)).toBe("sent");
  });

  it("reads another client's answer as closed, not as an error", async () => {
    const id = fresh();
    const send = vi.fn().mockRejectedValue(`no pending permission request ${id}`);
    expect(await answerOnce("task", id, send)).toBe("closed");
    expect(askClaimed("task", id)).toBe(true);
  });

  it("reads a task that ended first as closed, not as an error", async () => {
    const id = fresh();
    const send = vi.fn().mockRejectedValue(new Error("no running session task"));
    expect(await answerOnce("task", id, send)).toBe("closed");
  });

  // Exactly as the backend throws them: codex/questions.rs `respond` and
  // pi/desk.rs `compose`, both arriving as `Fail`'s message string.
  it.each([
    ["a Codex question", (id: string) => `no pending Codex question ${id}`],
    ["a pi session that tore down", () => "that pi session is no longer running"],
  ])("reads %s as closed and keeps the claim", async (_, text) => {
    const id = fresh();
    const send = vi.fn().mockRejectedValue(text(id));
    expect(await answerOnce("task", id, send)).toBe("closed");
    expect(askClaimed("task", id)).toBe(true);
  });

  it("gives the claim back on a real failure so the reader can retry", async () => {
    const id = fresh();
    const send = vi.fn().mockRejectedValueOnce(new Error("socket closed")).mockResolvedValue(undefined);
    await expect(answerOnce("task", id, send)).rejects.toThrow("socket closed");
    expect(askClaimed("task", id)).toBe(false);
    expect(await answerOnce("task", id, send)).toBe("sent");
  });
});

describe("askClosed", () => {
  // The exact text each backend path returns, as `Fail` serializes it.
  const closed: [string, string][] = [
    ["session.rs live", "no running session 01a24c58-9700-725b-af49-52203859f570"],
    ["session.rs / pi desk, entry taken", "no pending permission request 39612b39-b9c5-4d7d-b946-539d68cbbcc2"],
    ["codex questions respond", "no pending Codex question 39612b39-b9c5-4d7d-b946-539d68cbbcc2"],
    ["codex questions submit_async, entry gone", "This question was dismissed."],
    ["codex questions submit_async, session deleted", "session no longer exists"],
    ["pi desk compose / session.rs answer_questions", "that pi session is no longer running"],
    ["pi rpc send", "pi's stdin is closed"],
    ["pi rpc send, writer gone", "pi's stdin writer has stopped"],
    ["codex rpc send (Codex, fx, grok, ACP)", "the agent connection is closed"],
    ["codex rpc send, pipe gone", "the agent's input pipe is closed"],
    ["Claude Code write_line after exit", "Broken pipe (os error 32)"],
  ];

  it.each(closed)("reads %s as closed", (_, message) => {
    expect(askClosed(message)).toBe(true);
    expect(askClosed(new Error(message))).toBe(true);
  });

  it.each([
    "unknown permission option once",
    "this option carries no decision to send",
    "that request did not come from a pi dialog",
    "this control is not wired for this harness",
    "connection lost",
    "ws://127.0.0.1:7320 is not connected",
    "turn/steer failed: expected turn id does not match",
  ])("leaves a real failure open: %s", (message) => {
    expect(askClosed(message)).toBe(false);
  });

  it("matches the whole message, not a phrase inside another", () => {
    expect(askClosed("could not parse: no running session list")).toBe(false);
  });
});

describe("deliverAnswer", () => {
  it("closes a pi card whose session tore down, with no error shown", async () => {
    const id = fresh();
    const onError = vi.fn();
    const send = vi.fn().mockRejectedValue("that pi session is no longer running");
    expect(await deliverAnswer("task", id, send, onError)).toBe(true);
    expect(onError).not.toHaveBeenCalled();
  });

  it("shows a real failure and re-enables the card for a retry", async () => {
    const id = fresh();
    const onError = vi.fn();
    const send = vi.fn().mockRejectedValueOnce("connection lost").mockResolvedValue(undefined);
    expect(await deliverAnswer("task", id, send, onError)).toBe(false);
    expect(onError).toHaveBeenCalledWith("connection lost");
    expect(askClaimed("task", id)).toBe(false);
    expect(await deliverAnswer("task", id, send, onError)).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("answers true for the second copy, which has nothing left to do", async () => {
    const id = fresh();
    const send = vi.fn().mockResolvedValue(undefined);
    const onError = vi.fn();
    await deliverAnswer("task", id, send, onError);
    expect(await deliverAnswer("task", id, send, onError)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });
});
