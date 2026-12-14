import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { boatDriver } from "./boat.mjs";
import { now } from "./store.mjs";
import { setTimeout as wait } from "node:timers/promises";

if (!process.argv.includes("--bill-boat")) throw new Error("Pass --bill-boat to run a disposable small machine.");
const key = "sk-ant-" + randomUUID();
let count = 0;
const driver = boatDriver(async (url, request) => {
  assert.equal(request.headers["x-api-key"], key);
  count++;
  const { model } = JSON.parse(request.body);
  const events = [
    { type: "message_start", message: { id: randomUUID(), role: "assistant", type: "message", model,
      content: [], usage: { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, stop_reason: null, stop_sequence: null } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Proxy test passed" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 2 } },
    { type: "message_stop" },
  ];
  return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
});
const m = { id: randomUUID(), kind: "atom", size: "small", name: "Test" };
try {
  m.session = await driver.start(m, null, now() + 600, () => key, id => { m.provider = id; console.log("Created", id); });
  await driver.chat(m, "Test connection");
  await wait(5500);
  const { messages } = await driver.chat(m);
  console.log("Messages", messages.length, "proxy calls", count);
  assert(messages.some(msg => msg.text === "Proxy test passed"));
  await driver.stop(m, false);
  console.log("Stopped");
  assert.equal(await driver.start(m, null, now() + 600, () => key, () => {}), m.session);
  assert((await driver.chat(m)).messages.some(msg => msg.text === "Proxy test passed"));
  console.log("Resumed with transcript");
} finally {
  await driver.stop(m, true);
  console.log("Deleted disposable machine");
  if (m.provider) {
    const usage = JSON.parse(execFileSync("boat", ["--no-update","usage",m.provider,"--json"]));
    console.log("Cost", usage.dollars, "running", usage.running);
  }
}
