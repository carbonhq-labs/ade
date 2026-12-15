// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { CloudCrew } from "./CloudCrew";

let root: ReturnType<typeof createRoot>;
const scope = { workspace: "team", id: "parent" };
const consent = { model: "v1", github: "v2", size: "small", weight: 1 };
const reader = { mode: "reader", title: "Read", prompt: "Review code", paths: ["app.ts"] };
const writer = { mode: "writer", title: "Write", prompt: "Add tests", dependsOn: [1] };
const button = (label: string) => [...document.querySelectorAll("button")].find(b => b.textContent === label);
const field = (label: string) => document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
async function click(label: string) {
  expect(button(label), label).toBeDefined();
  await act(async () => button(label)!.click());
}
async function fill(el: HTMLInputElement | HTMLTextAreaElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const view: Record<string, unknown> = { owner: true, tasks: [], busy: false };
  const setup = { version: 0, repositories: [{ repo: "team/project", branch: "trunk", scripts: {}, commands: [], startup: [] }] };
  const request = vi.spyOn(cloud, "request").mockImplementation(async action =>
    action === "projectSetup" ? setup : structuredClone(view));
  const calls = (name: string) => request.mock.calls.filter(([a]) => a === name).map(([, data]) => data);
  async function render(machine: Partial<cloud.Machine> = {}, options: object = {}) {
    const m = { id: "parent", name: "Project", project: "p", state: "running", modelProvider: "openai", harness: "codex",
      kind: "task", creator: "me", size: "small", ...machine } as cloud.Machine;
    const w = { id: "team", plan: "plus", members: [], projects: [{ id: "p", creator: "other", size: "medium" }] };
    const overview = { delegation: true, user: { id: "me" }, versions: { openai: "v1", github: "v2" },
      sizes: [{ id: "small", weight: 1 }, { id: "medium", weight: 2 }], workspaces: [w], ...options } as unknown as cloud.Overview;
    await act(async () => root.render(<CloudCrew workspace="team" m={m} overview={overview} />));
  }
  return { render, calls, request, view };
}

it("requires delegation and project access but lets a teammate see limited status on a stopped Atom", async () => {
  const { render, view, calls } = fixture();
  for (const gate of [{ delegation: false }, { local: true }, { demo: true }, { preview: true }, { workspaces: [] }]) {
    await render({}, gate);
    expect(button("Crew")).toBeUndefined();
  }
  await render({ project: null });
  expect(button("Crew")).toBeUndefined();
  Object.assign(view, { owner: false, plan: { state: "Ready", tasks: [reader] }, report: { state: "Sent" },
    tasks: [{ ...writer, id: "a", state: "Decision", position: 2, question: "Private question", report: "Private report", machine: "writer" }] });
  await render({ state: "stopped", kind: "atom", creator: "someone" });
  expect(calls("crewList")).toEqual([]);
  await click("Crew");
  expect(calls("crewList")).toEqual([scope]);
  expect(document.body.textContent).toContain("2. Write");
  expect(document.body.textContent).toContain("Depends on 1");
  expect(document.body.textContent).toContain("Decision");
  expect(document.body.textContent).not.toMatch(/Private|Add tests|Sent|Open writer|Cancel task|Review plan/);
  expect(document.querySelector("textarea")).toBeNull();
});

it("only asks an idle parent, then edits the plan and binds writer approval to setup and costs", async () => {
  const { render, view, calls, request } = fixture();
  await render({ lease: { working: true } as cloud.Machine["lease"] });
  await click("Crew");
  await fill(document.querySelector("textarea")!, "Review the app");
  expect(button("Ask for a plan")!.disabled).toBe(true);
  await render();
  view.plan = { state: "Ready", tasks: [reader, writer] };
  await click("Ask for a plan");
  expect(calls("crewPlan")).toEqual([{ ...scope, goal: "Review the app", consent, requestId: expect.any(String) }]);
  expect(calls("crewStart")).toHaveLength(0);
  await fill(field("Task 2 title"), "Test retries");
  await fill(document.querySelector<HTMLInputElement>('[placeholder="Model API ID"]')!, "reader-model");
  expect(button("Approve and start")!.disabled).toBe(true);
  const checks = document.querySelectorAll<HTMLInputElement>('[type="checkbox"]');
  expect(checks[0].checked).toBe(true);
  await act(async () => checks[1].click());
  request.mockRejectedValueOnce(new Error("No acknowledgement"));
  await click("Approve and start");
  expect(document.body.textContent).toContain("No acknowledgement");
  expect(field("Task 2 title").value).toBe("Test retries");
  await click("Approve and start");
  expect(calls("crewStart")).toEqual([{
    ...scope, requestId: expect.any(String), tasks: [reader, { ...writer, title: "Test retries" }],
    expectedSetup: 0, expectedBranch: "trunk", readerModel: "reader-model", writerSize: "medium",
    consent: { ...consent, writerWeight: 2 },
  }, calls("crewStart")[0]]);
});

it("supports manual readers without setup and rejects hidden files, excess paths and missing models", async () => {
  const { render, calls } = fixture();
  await render({ state: "stopped" });
  await click("Crew");
  await click("Add manually");
  await fill(field("Task 1 title"), "Read");
  await fill(field("Task 1 instructions"), "Review code");
  const paths = document.querySelector<HTMLTextAreaElement>('[placeholder="src/index.ts"]')!;
  await fill(paths, "app.ts");
  const model = document.querySelector<HTMLInputElement>('[placeholder="Model API ID"]')!;
  await fill(model, "reader-model");
  expect(button("Approve and start")!.disabled).toBe(true);
  await render();
  await fill(model, "");
  expect(button("Approve and start")!.disabled).toBe(true);
  await fill(model, "reader-model");
  for (const bad of ["", "../x", ".env", "/tmp/x", "a".repeat(513), "a\nb\nc\nd\ne\nf\ng"]) {
    await fill(paths, bad);
    expect(button("Approve and start")!.disabled).toBe(true);
  }
  await fill(paths, "app.ts");
  await click("Approve and start");
  expect(calls("projectSetup")).toEqual([]);
  expect(calls("crewStart")).toEqual([{ ...scope, consent, readerModel: "reader-model", tasks: [reader], requestId: expect.any(String) }]);
});

it("preserves answers while polling, resets them for a new decision, and sends reports only after confirmation", async () => {
  const { render, view, calls } = fixture();
  const task = { ...writer, id: "child", position: 1, state: "Decision", machine: "vm", question: "<em>Continue?</em>", decisionId: "one" };
  Object.assign(view, { busy: true, tasks: [task], writerWeight: 2 });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await render();
  await click("Crew");
  expect(document.querySelector("em")).toBeNull();
  expect(document.body.textContent).toContain(task.question);
  await fill(field("Answer task 1"), "yes");
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  expect(field("Answer task 1").value).toBe("yes");
  task.decisionId = "two";
  await act(async () => vi.advanceTimersByTimeAsync(2500));
  expect(field("Answer task 1").value).toBe("");
  await fill(field("Answer task 1"), "continue");
  Object.assign(view, { busy: false, tasks: [{ ...task, state: "Completed", report: "Done" }] });
  await click("Send answer");
  expect(calls("crewAnswer")).toEqual([{ ...scope, task: "child", decisionId: "two", answer: "continue",
    consent: { ...consent, writerWeight: 2 }, requestId: expect.any(String) }]);
  expect(calls("crewReport")).toHaveLength(0);
  expect(button("Send reports to parent")!.disabled).toBe(true);
  await act(async () => document.querySelector<HTMLInputElement>('[type="checkbox"]')!.click());
  view.report = { state: "Sent" };
  await click("Send reports to parent");
  expect(calls("crewReport")).toEqual([{ ...scope, taskIds: ["child"], consent, requestId: expect.any(String) }]);
  expect(button("Send reports to parent")).toBeUndefined();
});

it("refreshes the workspace before navigating to a newly provisioned writer", async () => {
  const { render, view } = fixture();
  view.tasks = [{ ...writer, id: "child", position: 1, state: "Running", machine: "vm" }];
  const opened = vi.spyOn(cloud.openCloudTask, "emit");
  const refresh = vi.spyOn(cloud, "loadOverview").mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValue({ user: { id: "me" }, workspaces: [{ id: "team", machines: [{ id: "vm" }] }] } as cloud.Overview);
  await render();
  await click("Crew");
  await click("Open writer");
  expect(opened).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("Unavailable");
  await click("Open writer");
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(opened).toHaveBeenCalledWith("vm");
});

it("saves a report privately on the original machine without sending it to chat or waking a writer", async () => {
  const { render, view, calls } = fixture();
  view.tasks = [{ ...writer, id: "child", position: 1, state: "Completed", machine: "vm", report: "Résumé ✓" }];
  await render({ state: "stopped" }, { artifacts: true });
  await click("Crew");
  await click("Save private artifact");
  expect(calls("artifactCreate")).toEqual([{ workspace: "team", machine: "parent", requestId: expect.any(String),
    name: "Crew report 1 (child).txt", content: btoa(String.fromCharCode(...new TextEncoder().encode("Write\n\nRésumé ✓"))) }]);
  expect(document.body.textContent).toContain("Saved privately in Artifacts");
  expect(calls("crewReport")).toHaveLength(0);
  expect(calls("resume")).toHaveLength(0);
});

it("does not offer to share stopped, incomplete, unsuccessful or previously sent batches", async () => {
  const { render, view } = fixture();
  const task = { ...reader, id: "r", state: "Completed", position: 1, report: "Result" };
  for (const [state, extra] of [
    ["stopped", {}], ["running", { tasks: [{ ...task, state: "Failed" }] }],
    ["running", { tasks: [task, { ...task, id: "r2", state: "Sending", position: 2 }] }],
    ["running", { report: { state: "Interrupted" } }],
  ] as const) {
    Object.assign(view, { tasks: [task], ...extra });
    await render({ state });
    await click("Crew");
    expect(button("Send reports to parent")).toBeUndefined();
    await click("Close");
  }
});

it("cancels only waiting, queued or decision tasks and drops private data on access loss", async () => {
  const { render, view, calls, request } = fixture();
  Object.assign(view, { busy: true, tasks: ["Running", "Sending", "Decision"].map((state, i) =>
    ({ ...writer, id: `${i}`, state, position: i + 1, decisionId: "question" })) });
  await render();
  await click("Crew");
  expect([...document.querySelectorAll("button")].filter(b => b.textContent === "Cancel task")).toHaveLength(1);
  view.owner = false;
  await click("Cancel task");
  expect(calls("crewCancel")).toEqual([{ ...scope, task: "2", decisionId: "question" }]);
  expect(document.body.textContent).not.toContain("Add tests");
  await click("Close");
  request.mockRejectedValueOnce(new Error("Access denied"));
  await click("Crew");
  expect(document.body.textContent).toContain("Access denied");
  expect(document.body.textContent).not.toContain("Write");
});
