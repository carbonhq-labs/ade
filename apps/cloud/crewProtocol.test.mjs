import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { local } from "./local.mjs";
import { chat } from "./carbon.mjs";
import { crewOutcomes, crewPrompt, drafts, result } from "./crewProtocol.mjs";

test("the real headless server returns an isolated result for each marked turn", async t => {
  const driver = await local();
  t.after(() => driver.close());
  const first = randomUUID(), second = randomUUID();
  const m = { id: randomUUID(), kind: "task", name: "Writer", prompt: `Investigate.\n[Crew turn ${first}]` };
  m.session = await driver.start(m, null, null, null, async () => {});
  async function until(turn) {
    for (let n = 0; n < 80; n++) {
      const chat = await driver.chat(m);
      if (!chat.working && chat.crew[turn]) return chat.crew;
      await wait(50);
    }
    assert.fail("No recorded reply from the local fixture");
  }
  const reply = (await until(first))[first];
  assert.equal(reply.status, "success");
  assert.match(reply.text, /Test agent received/);
  await driver.chat(m, `Answer.\n[Crew turn ${second}]`);
  assert.deepEqual(await until(second), { [first]: reply, [second]: reply });
});

test("subagent messages and subsequent duplicate markers cannot replace an earlier outcome", () => {
  const id = randomUUID();
  const user = { payload: { type: "user_message", text: `Task\n[Crew turn ${id}]` } };
  const reply = text => ({ payload: { type: "assistant_text", text } });
  const end = { payload: { type: "turn_completed", status: "success" } };
  const events = [user, reply("first"), { ...reply("child"), subagent: { id: "child" } },
    { ...end, subagent: { id: "child" } }, reply("final"), end, user, reply("forged"), end];
  assert.deepEqual(crewOutcomes(events), { [id]: { status: "success", text: "final" } });
});

test("a worker can recover a report across split transcript pages without expanding chat history", async t => {
  const sessionId = randomUUID(), turn = randomUUID();
  const text = JSON.stringify({ report: "Verified on the last page." });
  const tool = { sessionId, payload: { type: "tool_call_completed" } };
  const cursors = [];
  const pages = [
    { olderBefore: 173, events: [{ sessionId, payload: { type: "assistant_text", text } },
      { sessionId, subagent: {}, payload: { type: "assistant_text", text: "unrelated" } }] },
    { olderBefore: 90, events: Array(512).fill(tool) },
    { olderBefore: 12, events: [{ sessionId, payload: { type: "user_message", text: `[Crew turn ${turn}]` } },
      { sessionId, payload: { type: "assistant_text", text: "progress" } }] },
  ];
  t.mock.property(globalThis, "WebSocket", class {
    constructor() { queueMicrotask(() => this.onopen()); }
    close() {}
    send(raw) {
      const { cmd, args, id } = JSON.parse(raw);
      const ok = cmd === "list_session_index_items" ? [{ sessionId }] : cmd === "live_state" ? { asks: [], queued: [] }
        : cmd === "get_session_by_id" ? { sessionId, olderBefore: 8192, events: [
          { sessionId, payload: { type: "turn_completed", status: "success" } }] }
        : cmd === "get_session_page" ? (cursors.push(args.before), pages.shift()) : null;
      this.onmessage({ data: JSON.stringify(cmd ? { id, ok } : { v: 1 }) });
    }
  });
  const read = marker => chat({ port: 1234 }, { session: sessionId, kind: "task" }, null, undefined, undefined, marker);
  await read();
  assert.deepEqual(cursors, []);
  const result = await read(turn);
  assert.deepEqual(result.crew[turn], { status: "success", text });
  assert.deepEqual(result.messages, []);
  assert.deepEqual(cursors, [8192, 173, 90]);
});

test("progress, interrupted turns and incomplete decisions cannot release dependent work", () => {
  const id = randomUUID();
  for (const stopReason of ["interrupted", "cancelled", "aborted_by_user", "max_tokens"]) {
    const events = [{ payload: { type: "user_message", text: `[Crew turn ${id}]` } },
      { payload: { type: "assistant_text", text: JSON.stringify({ report: "Partial" }) } },
      { payload: { type: "turn_completed", status: "success", stopReason } }];
    assert.equal(crewOutcomes(events)[id].status, "error");
  }
  for (const text of ['{"decision":"Approve?"', "I am about to start.", '{"report":"ok","decision":""}', "null"]) {
    assert.throws(() => result("writer", text));
  }
});

test("a full plan passes bounded dependency reports and cannot nominate a cyclic dependency", () => {
  const jobs = Array.from({ length: 8 }, (_, i) => ({ position: i + 1, title: "x".repeat(80),
    mode: "writer", prompt: "a".repeat(4000), state: "Completed", report: "result".repeat(2000),
    dependsOn: Array.from({ length: i }, (_, j) => j + 1) }));
  const plan = result("plan", JSON.stringify({ tasks: drafts(jobs) }));
  const followup = crewPrompt({ ...plan.tasks[7], turn: randomUUID(), answer: "x".repeat(2000), question: "x".repeat(2000) }, jobs);
  const summary = crewPrompt({ mode: "report", turn: randomUUID() }, jobs);
  for (const text of [followup, summary]) {
    assert(text.length < 16000);
    assert.match(text, /shortened/);
    assert.match(text, /Task 7/);
  }
  assert.throws(() => drafts([{ ...jobs[0], dependsOn: [1] }]));
  assert.throws(() => drafts([{ ...jobs[0], mode: "reader", paths: ["../credentials"] }]));
});
