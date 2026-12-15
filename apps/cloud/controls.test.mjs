import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { chat, control, pulse } from "./carbon.mjs";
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
let started = false;
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
  if (msg.type === "user" && !started) {
    started = true;
    ask("permission", "Read", { file_path: "README.md" });
  }
  const reply = msg.response?.response;
  if (msg.response?.request_id === "permission" && reply.behavior === "allow") {
    ask("question", "AskUserQuestion", { questions: [{ question: "Where?", options: [{ label: "Here" }] }] });
  }
  if (msg.response?.request_id === "question" && reply.updatedInput.answers["Where?"] === "Over there") {
    emit({ type: "assistant", message: { role: "assistant", model: "fixture", id: "reply", content: [{ type: "text", text: "Got it" }] } });
  }
  if (msg.request?.subtype === "interrupt") {
    emit({ type: "result", subtype: "success", result: "Stopped", is_error: false, duration_ms: 1, total_cost_usd: 0, num_turns: 1,
      modelUsage: {}, usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } });
  }
}
`;

test("carbon-serve restores held prompts and asks between calls and applies only current controls", async t => {
  const dir = await mkdtemp("/tmp/cloud-controls-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(dir + "/agent", agent);
  const driver = await local(dir + "/agent");
  t.after(() => driver.close());
  const m = { id: "machine", kind: "task", name: "Start", permissionMode: "manual" };
  m.session = await driver.start(m, null, null, null, async () => {});
  const act = data => driver.control(m, null, data);
  async function until(check) {
    for (let i = 0; i < 60; i++) {
      const row = await driver.chat(m);
      if (check(row)) return row;
      await wait(50);
    }
    assert.fail("The fixture did not reach the expected state.");
  }
  const initial = await until(row => row.asks.length === 1);
  assert.equal(initial.asks[0].type, "permission_requested");
  assert.equal(initial.asks[0].requestId, "permission");
  assert.deepEqual(await driver.pulse(m), { working: true, waiting: true, queued: [] });
  await assert.rejects(driver.chat(m, "Invalid", null, "other"), { status: 400 });
  const first = await driver.chat(m, "First", null, "queue");
  const second = await driver.chat(m, "Second", null, "queue");
  assert.ok(first.queuedId && second.queuedId && first.queuedId !== second.queuedId);
  const restored = await driver.chat(m);
  assert.equal(restored.queuedId, undefined);
  assert.deepEqual(restored.asks, initial.asks);
  assert.deepEqual(restored.queued, [{ id: first.queuedId, text: "First" }, { id: second.queuedId, text: "Second" }]);
  assert.deepEqual((await driver.pulse(m)).queued, restored.queued);
  await assert.rejects(act({ op: "cancelQueued", messageId: first.queuedId }), { status: 409 });
  const cancelled = await act({ op: "cancelQueued", messageId: second.queuedId });
  assert.deepEqual(cancelled.queued, first.queued);
  await assert.rejects(act({ op: "steerQueued", messageId: second.queuedId }), { status: 409 });
  const steered = await act({ op: "steerQueued", messageId: first.queuedId });
  assert.deepEqual(steered.queued, []);
  const direct = await driver.chat(m, "Now", null, "steer");
  assert.deepEqual(direct.messages.filter(m => m.role === "user").map(m => m.text), ["Start", "First", "Now"]);
  await assert.rejects(act({ op: "answer", requestId: "permission", answers: {} }), { status: 409 });
  const allow = { op: "permission", requestId: "permission", optionId: "once" };
  await assert.rejects(act({ ...allow, optionId: "forged" }), { status: 400 });
  await act(allow);
  await assert.rejects(act(allow), { status: 409 });
  await until(row => row.asks[0]?.type === "questions_asked");
  const answer = answers => act({ op: "answer", requestId: "question", answers });
  for (const bad of [null, [], { unknown: "Here" }, { "Where?": 42 }]) await assert.rejects(answer(bad), { status: 400 });
  assert.deepEqual((await answer({ "Where?": "Over there" })).asks, []);
  await until(row => row.messages.some(m => m.text === "Got it"));
  await act({ op: "interrupt" });
  await until(row => !row.working);
  assert.deepEqual(await driver.pulse(m), { working: false, waiting: false, queued: [] });
});

test("pulse covers children, but chat and decisions never cross session boundaries or expose secrets", async t => {
  const sessions = [{ sessionId: "main" }, { sessionId: "child", parentSessionId: "main" }, { sessionId: "outside", status: "in_progress" }];
  const question = { type: "questions_asked", requestId: "ask", questions: [{ question: "Where?", freeText: false, options: [{ label: "Here" }] }] };
  const live = {
    secrets: ["private"],
    asks: [{ sessionId: "child", payload: question }, { sessionId: "outside", payload: { ...question, requestId: "private" } }],
    queued: ["child", "outside"].map(sessionId => ({ sessionId, queued: [{ sessionId, id: "held", text: sessionId, attachmentPaths: ["private"] }] })),
  };
  t.mock.property(globalThis, "WebSocket", class {
    constructor() { queueMicrotask(() => this.onopen()); }
    close() {}
    send(raw) {
      const { cmd, id, args } = JSON.parse(raw);
      const ok = cmd === "live_state" ? live : cmd === "list_session_index_items" ? sessions :
        cmd === "get_session_by_id" ? { sessionId: args.sessionId, events: [] } : undefined;
      this.onmessage({ data: JSON.stringify(cmd ? { id, ok, err: !ok } : { v: 1 }) });
    }
  });
  const m = { session: "main" };
  const queued = [{ id: "held", text: "child" }];
  assert.deepEqual(await pulse({}, m), { working: true, waiting: true, queued });
  const main = await chat({}, m);
  assert.deepEqual(main.asks, []);
  assert.deepEqual(main.queued, []);
  assert.equal(main.working, false);
  const child = await chat({}, m, null, "child");
  assert.deepEqual(child.asks, [question]);
  assert.deepEqual(child.queued, queued);
  assert(!JSON.stringify([main, child]).includes("private"));
  const data = { op: "answer", requestId: "ask", answers: { "Where?": "Elsewhere" } };
  await assert.rejects(control({}, m, null, data), { status: 409 });
  await assert.rejects(control({}, m, "child", data), { status: 400 });
  await assert.rejects(control({}, m, "outside", { op: "interrupt" }), { status: 403 });
  live.asks.shift();
  live.queued.shift();
  assert.deepEqual(await pulse({}, m), { working: false, waiting: false, queued: [] });
  sessions[1].status = "in_progress";
  assert.deepEqual(await pulse({}, m), { working: true, waiting: false, queued: [] });
});
