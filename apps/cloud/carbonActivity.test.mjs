import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { taskSignals } from "./carbon.mjs";
import { local } from "./local.mjs";

const agent = `#!/usr/bin/env node
import { createInterface } from "node:readline";
if (process.argv.includes("--version")) {
  console.log("2.1.322 (Claude Code fixture)");
  process.exit(0);
}
const session_id = process.argv[process.argv.indexOf("--session-id") + 1];
function emit(event) { console.log(JSON.stringify({ session_id, ...event })); }
function ask(request_id, tool_name, input) {
  emit({ type: "assistant", message: { role: "assistant", model: "fixture", id: request_id,
    content: [{ type: "tool_use", id: request_id, name: tool_name, input }] } });
  emit({ type: "control_request", request_id, request: { subtype: "can_use_tool", tool_name, tool_use_id: request_id, input } });
}
const result = { type: "result", duration_ms: 1, total_cost_usd: 0, num_turns: 1, modelUsage: {},
  usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } };
let first = true;
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
  if (msg.type === "user") {
    if (first) emit({ ...result, subtype: "success", is_error: false, result: "Private text" });
    else ask("read", "Read", { file_path: "private.txt" });
    first = false;
  }
  if (msg.response?.request_id === "read" && msg.response.response.behavior === "allow") {
    ask("where", "AskUserQuestion", { questions: [{ question: "Where?", options: [{ label: "Here" }] }] });
  }
  if (msg.request?.subtype === "interrupt") {
    emit({ ...result, subtype: "error_during_execution", terminal_reason: "aborted_tools" });
  }
}
`;

test("carbon-serve reports a fast first turn without a chat reader, then outstanding asks and an interrupt", async t => {
  const dir = await mkdtemp("/tmp/cloud-activity-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(dir + "/agent", agent);
  const driver = await local(dir + "/agent");
  t.after(() => driver.close());
  const m = { id: "machine", kind: "task", name: "Start", permissionMode: "manual" };
  const start = Math.floor(Date.now() / 1000);
  m.session = await driver.start(m, null, null, null, async () => {});
  let cursor = null;
  async function next(kind, id) {
    for (let i = 0; i < 80; i++) {
      const poll = await driver.taskSignals(m, cursor);
      cursor = poll.cursor;
      if (!poll.events.length) {
        await wait(50);
        continue;
      }
      const [event] = poll.events;
      assert.ok(event.id && event.created >= start && event.created <= Math.floor(Date.now() / 1000));
      assert.deepEqual(poll.events, [{ kind, id: id ?? event.id, created: event.created }]);
      return poll;
    }
    assert.fail(`Missing ${kind} signal`);
  }
  const first = await next("completed");
  assert.equal(cursor, first.events[0].id);
  assert.deepEqual(await driver.taskSignals(m, cursor), { cursor, events: [] });
  await driver.chat(m, "Read");
  const permission = await next("permission", "read");
  assert.notEqual(cursor, "read");
  assert.deepEqual((await driver.taskSignals(m, cursor)).events, permission.events);
  await driver.control(m, null, { op: "permission", requestId: "read", optionId: "once" });
  await next("question", "where");
  await driver.control(m, null, { op: "answer", requestId: "where", answers: { "Where?": "Here" } });
  await driver.control(m, null, { op: "interrupt" });
  await next("interrupted");
  assert.deepEqual(await driver.taskSignals(m, cursor), { cursor, events: [] });
});

const sessionId = "main";
const poll = after => taskSignals({}, { session: sessionId }, after);
const done = (id, payload, fields) => ({ sessionId, id, payload: { type: "turn_completed", status: "success", ...payload }, ...fields });
const ask = (requestId, seq, type = "questions_asked") => ({
  sessionId, seq, id: "not-the-request-id", payload: { type, requestId, text: "Private" },
});

function carbon(t, pages, asks = []) {
  const calls = [];
  t.mock.property(globalThis, "WebSocket", class {
    constructor() { queueMicrotask(() => this.onopen()); }
    close() {}
    send(raw) {
      const { cmd, id, args } = JSON.parse(raw);
      if (!cmd) return this.onmessage({ data: JSON.stringify({ v: 1 }) });
      calls.push({ cmd, args });
      const reply = cmd === "live_state" ? { asks, secrets: ["Private"] } : pages.shift();
      this.onmessage({ data: JSON.stringify(reply?.err ? { id, err: reply.err } : { id, ok: reply ?? null }) });
    }
  });
  return calls;
}

test("recovery merges only main-session signals by sequence, without text, duplicates or live cursors", async t => {
  const calls = carbon(t, [{ reset: false, events: [
    done("child", {}, { sessionId: "child" }),
    done("sub", {}, { subagent: { id: "agent" } }),
    done("one", { finalText: "Private" }, { seq: 1, ts: "2026-01-01T00:00:00.999Z" }),
    done("two", { authFailed: true }, { seq: 3, ts: "invalid" }),
    done("three", { status: "error" }, { seq: 4 }),
    done("three", { status: "error" }, { seq: 4 }),
    done("four", { stopReason: "cancelled" }, { seq: 5 }),
    done("five", { stopReason: "interrupted" }, { seq: 6 }),
    done("six", { stopReason: "max_tokens" }, { seq: 7 }),
    ask("answered", 8),
    { sessionId, id: "last", payload: { type: "user_message", text: "Private" } },
    done("other", {}, { sessionId: "other" }),
  ] }], [
    ask("permission", 9, "permission_requested"), ask("question", 2), ask("question", 2),
    { ...ask("child", 10), sessionId: "child" }, { ...ask("sub", 11), subagent: { id: "agent" } },
    ask("noise", 12, "permission_decided"),
  ]);
  assert.deepEqual(await poll("saved"), { cursor: "last", events: [
    { kind: "completed", id: "one", created: 1767225600 },
    { kind: "question", id: "question" },
    { kind: "failed", id: "two" },
    { kind: "failed", id: "three" },
    { kind: "interrupted", id: "four" },
    { kind: "interrupted", id: "five" },
    { kind: "failed", id: "six" },
    { kind: "permission", id: "permission" },
  ] });
  assert.deepEqual(calls, [
    { cmd: "get_session_recovery", args: { sessionId, after: ["saved"] } },
    { cmd: "live_state", args: {} },
  ]);
});

test("reset follows byte offsets through a split turn and stops at the exact cursor", async t => {
  const calls = carbon(t, [
    { reset: true, events: [done("new")], olderBefore: 2 ** 32 + 1 },
    { events: [{ sessionId, id: "tool", payload: { type: "tool_call_completed" } }], olderBefore: 400 },
    { events: [done("old"), done("saved"), done("first")], olderBefore: 123 },
  ]);
  assert.deepEqual(await poll("saved"), { cursor: "new", events: [
    { id: "first", kind: "completed" }, { id: "new", kind: "completed" },
  ] });
  assert.deepEqual(calls.slice(1, -1), [
    { cmd: "get_session_page", args: { sessionId, turns: 30, before: 2 ** 32 + 1 } },
    { cmd: "get_session_page", args: { sessionId, turns: 30, before: 400 } },
  ]);
});

test("a bounded gap reports only observed terminal events, not an inferred outcome for a prompt", async t => {
  const pages = [400, 300, 200, 100, 50].map(olderBefore => ({
    reset: true, olderBefore, events: [{ sessionId, id: String(olderBefore), payload: { type: "user_message" } }],
  }));
  pages[1].events.push(done("observed"));
  const calls = carbon(t, pages);
  assert.deepEqual(await poll("far-away"), { cursor: "400", events: [{ id: "observed", kind: "completed" }] });
  assert.equal(calls.length, 5);
});

test("old servers use a bounded snapshot; a replaced log does not replay past turns", async t => {
  const calls = carbon(t, [
    { err: "unknown command get_session_recovery" },
    { sessionId, events: [done("saved"), done("new")] },
    { reset: true, events: [done("replacement")], olderBefore: null },
  ]);
  assert.deepEqual(await poll("saved"), { cursor: "new", events: [{ id: "new", kind: "completed" }] });
  assert.deepEqual(calls[1], { cmd: "get_session_by_id", args: { sessionId, turns: 30 } });
  assert.deepEqual(await poll("new"), { cursor: "replacement", events: [] });
});

test("unavailable sessions, nonadvancing byte offsets and RPC errors cannot advance the saved cursor", async t => {
  carbon(t, [
    { sessionId: "other", events: [] },
    { reset: true, events: [], olderBefore: 75 }, { events: [], olderBefore: 75 },
    { err: "private error details" },
  ]);
  await assert.rejects(poll(null), { status: 409 });
  await assert.rejects(poll("id"), { status: 502 });
  await assert.rejects(poll("id"), { status: 502, message: "Cloud couldn’t reach Carbon on this machine." });
});

test("an unresponsive machine does not hold a worker poll for the normal chat timeout", async t => {
  let closed = false;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.property(globalThis, "WebSocket", class {
    close() { closed = true; }
  });
  const result = assert.rejects(poll("saved"), { status: 502 });
  t.mock.timers.tick(5000);
  assert.ok(closed);
  await result;
});
