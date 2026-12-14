#!/usr/bin/env node
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

if (process.argv.includes("--version")) {
  console.log("2.1.322 (Claude Code fixture)");
  process.exit(0);
}
const session_id = process.argv[process.argv.findIndex(a => a === "--session-id" || a === "--resume") + 1];
for await (const line of createInterface({ input: process.stdin })) {
  const msg = JSON.parse(line);
  if (msg.type !== "user") continue;
  const input = JSON.stringify(msg.message.content);
  const job = input.match(/Carbon canvas job ([a-f0-9-]{36})/i)?.[1];
  const text = job ? JSON.stringify({ job, add: [{ kind: "Text", x: 80, y: parseInt(job.slice(0, 3), 16) % 400,
    text: "Test edit " + job.slice(0, 6) }], update: [], remove: [] }) : "Test agent received the message. No model was billed.";
  console.log(JSON.stringify({ type: "assistant", session_id, message: {
    model: "fixture", role: "assistant", id: randomUUID(), content: [{ type: "text", text }],
  } }));
  console.log(JSON.stringify({ type: "result", subtype: "success", session_id, result: text,
    is_error: false, duration_ms: 10, total_cost_usd: 0, num_turns: 1, modelUsage: {},
    usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  }));
}
