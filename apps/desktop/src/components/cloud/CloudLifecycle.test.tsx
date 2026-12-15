// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { CloudTaskChat } from "./CloudTaskChat";
import Workspace from "./Workspace";

const scope = { workspace: "studio", id: "machine" };
const conversation = { ...scope, task: null };
const permission = { type: "permission_requested", requestId: "permission-id", toolName: "Bash", input: { command: "pnpm test" },
  options: [{ id: "allow", label: "Allow once", kind: "once" }] };
const question = { type: "questions_asked", requestId: "question-id", questions: [
  { question: "Which tests?", options: [], multiSelect: false, freeText: true },
] };
const queued = [{ id: "first", text: "First" }, { id: "last", text: "Last" }];
const button = (label: string) => [...document.querySelectorAll("button")].find(b => b.textContent === label);
const message = () => document.querySelector<HTMLTextAreaElement>('[name="prompt"]')!;
async function click(label: string) {
  expect(button(label), label).toBeDefined();
  await act(async () => button(label)!.click());
}
async function fill(text: string, el: HTMLInputElement | HTMLTextAreaElement = message()) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const chat = { messages: [], tasks: [], working: true, asks: [permission, question], queued };
  const prompts = [{ id: "lost", state: "uncertain", text: "Review my changes" }, { id: "live", state: "queued", text: "Still queued" }];
  let jobs: cloud.Job[] = [];
  const request = vi.spyOn(cloud, "request").mockImplementation(async (action, data) => {
    if (action === "pending") return { prompts };
    if (action === "jobStart") jobs = [{ id: "run", state: "starting", command: "pnpm test", started: 100, deadline: 3700 }];
    if (action === "jobCancel") jobs = [{ ...jobs[0], state: "cancelled", output: "<script>doNotRun()</script>" }];
    if (action.startsWith("job")) return { jobs };
    if (action === "control" && data && "requestId" in data) chat.asks = chat.asks.filter(a => a.requestId !== data.requestId);
    return chat;
  });
  const overview = { lifecycle: true, jobs: true, user: { id: "me" }, agents: {}, connections: [] } as unknown as cloud.Overview;
  vi.spyOn(cloud, "loadOverview").mockResolvedValue(overview);
  const m = { id: scope.id, creator: "me", state: "running", kind: "task", name: "Test task" } as cloud.Machine;
  const w = { id: scope.workspace, projects: [], members: [], reserved: 0, machines: [m] } as unknown as cloud.Workspace;
  const render = async () => act(async () => root.render(<CloudTaskChat w={w} m={m} overview={overview} close={vi.fn()} />));
  const starts = () => request.mock.calls.filter(([path]) => path === "jobStart");
  async function submitJob(label: string) {
    const count = starts().length;
    await act(async () => {
      button(label)!.click();
      await vi.waitFor(() => expect(starts()).toHaveLength(count + 1));
    });
  }
  return { request, render, m, w, overview, starts, submitJob };
}

it("lets a collaborator steer, queue, interrupt and cancel only the newest message without seeing owner controls", async () => {
  const { request, m, render } = fixture();
  m.creator = "someone-else";
  await render();
  expect(request.mock.calls.map(([path]) => path)).toEqual(["presence", "read"]);
  expect(button("Machine")).toBeUndefined();
  expect(button("Allow once")).toBeUndefined();
  expect(document.body.textContent).not.toContain("Which tests?");
  expect(document.body.textContent).toContain("Waiting for the machine owner");
  expect([...document.querySelectorAll("button")].filter(b => b.textContent === "Cancel")).toHaveLength(1);
  await click("Cancel");
  expect(request).toHaveBeenLastCalledWith("control", { ...conversation, op: "cancelQueued", messageId: "last" });
  await click("Steer now");
  expect(request).toHaveBeenLastCalledWith("control", { ...conversation, op: "steerQueued", messageId: "first" });
  await fill("Later");
  await click("Queue");
  expect(request).toHaveBeenLastCalledWith("send", { ...conversation, prompt: "Later", delivery: "queue" });
  expect(message().value).toBe("");
  await fill("Now");
  await click("Steer");
  expect(request).toHaveBeenLastCalledWith("send", { ...conversation, prompt: "Now", delivery: "steer" });
  await click("Stop turn");
  expect(request).toHaveBeenLastCalledWith("control", { ...conversation, op: "interrupt" });
});

it("routes raw asks by request ID and allows retry after a failed reply", async () => {
  const { request, render } = fixture();
  await render();
  request.mockRejectedValueOnce(new Error("Try again"));
  await click("Allow once");
  expect(button("Allow once")?.disabled).toBe(false);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Try again");
  await click("Allow once");
  expect(request).toHaveBeenLastCalledWith("control", { ...conversation, op: "permission", requestId: "permission-id", optionId: "allow" });
  expect(button("Allow once")).toBeUndefined();
  await fill("Just unit tests", document.querySelector('[aria-label="Another answer"]')!);
  await click("Send");
  expect(request).toHaveBeenLastCalledWith("control", { ...conversation, op: "answer", requestId: "question-id", answers: { "Which tests?": "Just unit tests" } });
});

it("copies an uncertain prompt only on request without overwriting a draft, sending or dismissing", async () => {
  const { request, render } = fixture();
  await render();
  expect(document.body.textContent).not.toContain("Still queued");
  expect(message().value).toBe("");
  await fill("Draft");
  expect(button("Copy to composer")?.disabled).toBe(true);
  await fill("");
  await click("Copy to composer");
  expect(message().value).toBe("Review my changes");
  expect(request.mock.calls.map(([path]) => path)).toEqual(["pending", "presence", "read"]);
  await click("Dismiss");
  expect(request).toHaveBeenLastCalledWith("dismissPending", { ...scope, promptId: "lost" });
  expect(button("Copy to composer")).toBeUndefined();
  expect(message().value).toBe("Review my changes");
});

it("checks for recovery after a failed send without replaying it", async () => {
  const { request, render } = fixture();
  await render();
  await click("Dismiss");
  await fill("Review my changes");
  request.mockRejectedValueOnce(new Error("Connection lost"));
  await click("Queue");
  expect(request.mock.calls.filter(([path]) => path === "send")).toHaveLength(1);
  expect(request).toHaveBeenLastCalledWith("pending", scope);
  expect(button("Copy to composer")?.disabled).toBe(true);
  expect(message().value).toBe("Review my changes");
});

it("keeps job history owner-only and submits bounded commands once, with cancellation by job ID", async () => {
  const { request, render, submitJob } = fixture();
  await render();
  await click("Machine");
  expect(request).toHaveBeenCalledWith("jobList", scope);
  await click("Keep awake");
  expect(request).toHaveBeenCalledWith("keepAwake", { ...scope, enabled: true });
  await fill("pnpm test", document.querySelector('input[placeholder="pnpm test"]')!);
  const timeout = document.querySelector<HTMLInputElement>('input[type="number"]')!;
  await fill("361", timeout);
  expect(button("Start job")?.disabled).toBe(true);
  await fill("60", timeout);
  await submitJob("Start job");
  expect(request).toHaveBeenCalledWith("jobStart", { ...scope, command: "pnpm test", timeout: 3600, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  expect(button("Start job")).toBeUndefined();
  await click("Cancel job");
  expect(request).toHaveBeenCalledWith("jobCancel", { ...scope, job: "run" });
  expect(document.body.textContent).toContain("Cancelled");
  expect(document.querySelector('[role="dialog"] pre')?.textContent).toContain("<script>doNotRun()</script>");
  expect(document.querySelector("script")).toBeNull();
});

it("leaves an uncertain start to the owner and retries the same command with its original identity", async () => {
  const { request, render, starts, submitJob } = fixture();
  await render();
  await click("Machine");
  await fill("pnpm test", document.querySelector('input[placeholder="pnpm test"]')!);
  request.mockRejectedValueOnce(new Error("Connection lost"));
  await submitJob("Start job");
  expect(button("Retry start")).toBeDefined();
  const first = starts()[0][1] as { requestId: string };
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(first.requestId);
  expect(JSON.stringify(localStorage)).not.toContain("pnpm test");
  await click("Refresh");
  expect(starts()).toHaveLength(1);
  await submitJob("Retry start");
  expect(button("Cancel job")).toBeDefined();
  expect(starts()).toEqual([["jobStart", first], ["jobStart", first]]);
});

it("retains legacy sends without lifecycle and never offers managed jobs in previews", async () => {
  const { request, render, overview } = fixture();
  overview.lifecycle = false;
  await render();
  expect(button("Machine")).toBeUndefined();
  expect(button("Queue")).toBeUndefined();
  expect(button("Allow once")).toBeUndefined();
  await fill("Hello");
  await act(async () => message().form!.requestSubmit());
  expect(request.mock.calls).toEqual([["read", conversation], ["send", { ...conversation, prompt: "Hello" }]]);
  overview.lifecycle = true;
  overview.preview = true;
  await render();
  await click("Machine");
  expect(button("Keep awake")).toBeDefined();
  expect(request.mock.calls.some(([path]) => path.startsWith("job"))).toBe(false);
});

it("shows why a stopped Atom slept and labels a running machine’s reservation without a cutoff", async () => {
  const { m, w, overview } = fixture();
  const lease = { reason: "Idle timeout", heartbeat: 1, activity: 1, job: false, working: false, waiting: false, deadline: null, awakeUntil: null };
  w.machines.push({ ...m, id: "atom", kind: "atom", state: "stopped", lease });
  m.deadline = 1234;
  m.lease = { ...lease, waiting: true, reason: null };
  await act(async () => root.render(<Workspace w={w} overview={overview} launch={{}} plan={{ id: "plus", name: "Plus", dollars: 20, minutes: 100 }}
    run={vi.fn()} refresh={vi.fn()} connect={vi.fn()} />));
  expect(document.body.textContent).toContain("Idle timeout");
  expect(document.body.textContent).toContain("Waiting for input");
  expect(document.body.textContent).toContain("reserved until");
  expect(document.body.textContent).not.toContain("stops");
});

it("pulses every 45 seconds only in the visible, focused conversation", async () => {
  vi.useFakeTimers();
  const { render, request, m } = fixture();
  m.creator = "other";
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const rects = vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
  const pulses = () => request.mock.calls.filter(([path]) => path === "presence");
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(45000); });
  await render();
  expect(pulses()).toEqual([["presence", { ...scope, kind: "interactive" }]]);
  await tick();
  expect(pulses()).toHaveLength(2);
  rects.mockReturnValue({ length: 0 } as DOMRectList);
  await tick();
  rects.mockReturnValue({ length: 1 } as DOMRectList);
  focus.mockReturnValue(false);
  await tick();
  focus.mockReturnValue(true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  await tick();
  expect(pulses()).toHaveLength(2);
});
