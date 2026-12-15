import assert from "node:assert/strict";
import { test } from "node:test";
import { history } from "./carbon.mjs";

const machine = { session: "previous", kind: "task" };
const conn = { port: 1234 };

function carbon(t, ...pages) {
  const calls = [];
  t.mock.property(globalThis, "WebSocket", class {
    constructor() { queueMicrotask(() => this.onopen()); }
    close() {}
    send(raw) {
      const { cmd, id, args } = JSON.parse(raw);
      if (cmd) calls.push({ cmd, args });
      this.onmessage({ data: JSON.stringify(cmd ? { id, ok: pages.shift() ?? null } : { v: 1 }) });
    }
  });
  return calls;
}

test("previous chat reads only the selected log, following byte cursors even across filtered pages", async t => {
  const sessionId = machine.session;
  const before = 2 ** 32 + 17;
  const calls = carbon(t, {
    sessionId, olderBefore: before, status: "in_progress",
    events: [
      { sessionId: "current", payload: { type: "user_message", text: "private" } },
      { sessionId, payload: { type: "assistant_text", text: "Done" } },
    ],
  }, {
    olderBefore: 713,
    events: [{ sessionId, payload: { type: "thinking" } }],
  }, {
    olderBefore: null,
    events: [
      { sessionId, payload: { type: "user_message", text: "Check" } },
      { sessionId, payload: { type: "tool_call_started", name: "Read", input: { path: "file" } } },
      { sessionId: "current", payload: { type: "assistant_text", text: "private" } },
      { sessionId, payload: { type: "tool_call_completed", result: { text: "Contents" } } },
    ],
  });
  const tail = await history(conn, machine);
  assert.deepEqual(tail, { messages: [{ role: "assistant", text: "Done" }], olderBefore: before });
  const middle = await history(conn, machine, tail.olderBefore);
  assert.deepEqual(middle, { messages: [], olderBefore: 713 });
  assert.deepEqual(await history(conn, machine, middle.olderBefore), {
    olderBefore: null, messages: [
      { role: "user", text: "Check" }, { role: "tool", text: 'Read {"path":"file"}' }, { role: "output", text: "Contents" },
    ],
  });
  assert.deepEqual(calls, [
    { cmd: "get_session_by_id", args: { sessionId, turns: 30 } },
    { cmd: "get_session_page", args: { sessionId, turns: 30, before } },
    { cmd: "get_session_page", args: { sessionId, turns: 30, before: 713 } },
  ]);
});

test("history rejects invalid offsets before opening a connection", async t => {
  const calls = carbon(t);
  for (const before of [0, -1, 0.5, 2 ** 53, Infinity, NaN, "5", {}, [], true, null]) {
    await assert.rejects(history(conn, machine, before), { status: 400 });
  }
  assert.deepEqual(calls, []);
});

test("history refuses mismatched sessions and cursors that cannot advance", async t => {
  carbon(t, { sessionId: "current", events: [] }, { events: [], olderBefore: 500 }, { events: [], olderBefore: "100" });
  await assert.rejects(history(conn, machine), { status: 409 });
  await assert.rejects(history(conn, machine, 500), { status: 502 });
  await assert.rejects(history(conn, machine, 500), { status: 502 });
});
