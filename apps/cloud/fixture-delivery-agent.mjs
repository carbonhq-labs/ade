#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpath, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline";

if (process.argv.includes("--version")) {
  console.log("2.1.322 (Claude Code fixture)");
  process.exit(0);
}

const session_id = process.argv[process.argv.findIndex(a => a === "--session-id" || a === "--resume") + 1];
for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.type !== "user") continue;
  const input = JSON.stringify(message.message.content);
  assert.equal(process.cwd(), await realpath(process.env.HOME + "/project"));
  let text;
  if (input.includes("Fix the failure or review finding")) {
    assert.match(input, /Failed check:/);
    await writeFile("label.cjs", 'module.exports = count => count + (count === 1 ? " item" : " items");\n');
    text = "Fixed plural labels.";
  } else if (input.includes("Show the item count")) {
    await writeFile("label.cjs", 'module.exports = count => count + " item";\n');
    text = "Implemented the item label.";
  } else {
    assert.match(input, /Verify the handoff/);
    text = "Handoff verified.";
  }
  execFileSync(process.execPath, ["check.cjs"]);
  const preview = execFileSync(process.execPath, ["-p", "require('./label.cjs')(2)"], { encoding: "utf8" }).trim();
  text += ` Local test passed. Preview: ${preview}.`;
  console.log(JSON.stringify({ type: "assistant", session_id, message: {
    model: "fixture", role: "assistant", id: randomUUID(), content: [{ type: "text", text }],
  } }));
  console.log(JSON.stringify({ type: "result", subtype: "success", session_id, result: text,
    is_error: false, duration_ms: 10, total_cost_usd: 0, num_turns: 1, modelUsage: {},
    usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  }));
}
