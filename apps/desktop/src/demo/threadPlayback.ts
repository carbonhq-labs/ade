import { emit } from "@tauri-apps/api/event";
import { handoff } from "./handoff";
import { chatEvent, completed, handoffResult, handoffUsage, prompt } from "./threadChats";
import type { AgentEvent, AgentEventPayload, SessionIndexItem, ToolType } from "@/types/events";

type Step = [seconds: number, type: ToolType, label: string, detail: string, reviewers?: { label: string; description: string }[]];
const thought = (seconds: number): Step => [seconds, "other", "Thought", "Reviewing the last result and choosing the next check."];
const opening: Step[] = [
  [3, "file_read", "Read preview.ts", "Checked the invitation and owner access rules."],
  [2, "search", "Found 4 preview tests", "Located the owner and teammate fixtures."],
  thought(3),
  [6, "other", "Started two checks", "Verified the owner and teammate fixtures independently.", [
    { label: "Subagent 1", description: "Check the owner’s controls" },
    { label: "Subagent 2", description: "Check Sam’s invitation" },
  ]],
  [2, "web", "Opened Forge as the owner", "The welcome screen matches the canvas."],
  [1, "web", "Invited Sam", "Only the Forge preview is shared."],
  [2, "web", "Opened Sam’s session", "The invitation opened the same preview in a second session."],
  thought(2),
];
const recording: Step[] = [
  [1.3, "web", "Sent a reply as Sam", "The owner received Sam’s comment."],
  [1, "web", "Revoked Sam’s invitation", "The owner still has access."],
  [1.2, "web", "Retried the preview link", "Sam could no longer open the preview."],
  [1.6, "shell", "Ran 161 Cloud tests", "All 161 tests passed."],
  [0.8, "shell", "Checked ade#59", "TypeScript and Cloud tests passed. The desktop build is still running."],
];
const runs = new Map<string, AbortController>();
export function cancelRun(id: string) {
  runs.get(id)?.abort();
  runs.delete(id);
}

export type Reply = { text: string; subagent?: string };
export async function playback(item: SessionIndexItem, events: AgentEvent[], mode: boolean | Reply = false) {
  const replay = mode === true;
  const custom = typeof mode === "object" ? mode : null;
  const { sessionId } = item;
  cancelRun(sessionId);
  const controller = new AbortController();
  runs.set(sessionId, controller);
  function wait(ms: number) {
    return new Promise<void>(resolve => {
      const timer = setTimeout(finish, ms);
      function finish() {
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", finish);
        resolve();
      }
      controller.signal.addEventListener("abort", finish, { once: true });
    });
  }
  const start = Date.now() - (replay ? 24000 : 0);
  let clock = start;
  function send(payload: AgentEventPayload, time = Date.now(), subagent: AgentEvent["subagent"] = null) {
    if (controller.signal.aborted) return;
    const event = chatEvent(item, events.length + 1, payload, new Date(time).toISOString());
    event.subagent = subagent;
    if (payload.type !== "delta") events.push(event);
    return emit("agent_event", event);
  }
  async function stream(text: string) {
    const block = { messageId: crypto.randomUUID(), index: 0 };
    await send({ type: "delta", delta: "block_start", block, blockType: { type: "text" } });
    for (const word of text.match(/\S+\s*/g) ?? []) {
      if (controller.signal.aborted) return;
      await send({ type: "delta", delta: "text_delta", block, text: word });
      await wait(55);
    }
    await send({ type: "assistant_text", text, block });
  }
  async function step([seconds, toolType, title, detail, agents = []]: Step, past = false, openedPull?: number) {
    const callId = crypto.randomUUID();
    await send({ type: "tool_call_started", name: title, title, callId, toolType,
      input: { description: detail }, rawInput: null }, past ? clock : Date.now());
    const reviewersForStep = agents.map(agent => ({ ...agent, id: crypto.randomUUID() }));
    for (const { id, label, description } of reviewersForStep) {
      await send({ type: "subagent_started", agentId: id, label, description, prompt: description },
        past ? clock : Date.now(), { id, label });
    }
    if (past) clock += seconds * 1000;
    else await wait(seconds * 1000);
    for (const { id, label } of reviewersForStep) {
      await send({ type: "subagent_completed", agentId: id, status: "completed", summary: null, usage: null },
        past ? clock : Date.now(), { id, label });
    }
    await send({ type: "tool_call_completed", callId,
      result: { text: detail, isError: title === "Script failed", structured: openedPull ? { openedPull } : null, images: [],
        durationMs: seconds * 1000, exitCode: null } }, past ? clock : Date.now());
  }

  item.status = "in_progress";
  await wait(80);
  if (controller.signal.aborted) return;
  await emit("session_status", { sessionId, status: item.status, modified: null });
  if (custom?.subagent) {
    const callId = crypto.randomUUID();
    const agentId = "task-" + callId;
    const label = "Reviewer";
    const description = custom.subagent;
    const agent = (payload: AgentEventPayload) => send(payload, Date.now(), { id: callId, label });
    await send({ type: "tool_call_started", callId, name: "Task", title: "Ran a subagent", toolType: "subagent_spawn",
      input: { description, prompt: description, subagent_type: label }, rawInput: null });
    await agent({ type: "subagent_started", agentId, label, description, prompt: description });
    if (controller.signal.aborted) return;
    await wait(900);
    await agent({ type: "subagent_progress", agentId, description: "Checking the branch and tests", lastTool: "Read", usage: null });
    if (controller.signal.aborted) return;
    await wait(2800);
    await agent({ type: "subagent_completed", agentId, status: "completed", summary: custom.text, usage: null });
    await send({ type: "tool_call_completed", callId, result: { text: custom.text, isError: false,
      structured: null, images: [], durationMs: 3700, exitCode: null } });
  } else if (custom) {
    await step(thought(0.45));
  } else if (replay) {
    await send(prompt(handoff.prompt), start);
    await step(thought(3), true);
    await send({ type: "assistant_text", block: null,
      text: handoff.intro }, clock);
    clock = Date.now() - opening.reduce((ms, action) => ms + action[0] * 1000, 0);
    for (const action of opening) await step(action, true);
  } else {
    await step(thought(1));
    await stream("I’ll check the current branch and run the focused tests.");
  }
  const followUp: Step[] = [
    [0.4, "shell", "Ran git status", "On branch " + item.branch],
    [0.9, "file_read", "Read 2 files", "README.md and package.json"],
    thought(1.5), [0.8, "search", "Ran 3 searches", "Found the test scripts and matching fixtures."],
    thought(1), [2, "shell", "Ran pnpm test", "8 tests passed."],
  ];
  for (const action of custom ? [] : replay ? recording : followUp) {
    if (controller.signal.aborted) return;
    await step(action, false, replay && action === recording.at(-1) ? handoff.number : undefined);
  }
  const reply = custom ? custom.text : replay ? handoffResult :
    "All **8 tests passed** on `" + item.branch + "`. The working tree is unchanged.";
  if (controller.signal.aborted) return;
  await stream(reply);
  if (controller.signal.aborted) return;
  await send(completed(reply, Date.now() - start, replay ? handoffUsage : null));
  item.status = "completed";
  item.modified = new Date().toISOString();
  runs.delete(sessionId);
  await emit("session_status", { sessionId, status: item.status, modified: item.modified });
}
