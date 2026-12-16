// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { CloudTaskChat, CloudTaskRows } from "./CloudTaskChat";

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (label: string) => [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent?.trim()) === label);
async function click(label: string) {
  expect(button(label), label).toBeDefined();
  await act(async () => button(label)!.click());
}
async function choose(label: string, value: string) {
  await act(async () => { button(label)!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(o => o.textContent?.startsWith(value));
  expect(option, value).toBeDefined();
  await act(async () => option!.click());
}
async function fill(label: string, value: string) {
  const field = document.querySelector<HTMLInputElement>(`[name="${label}"], [aria-label="${label}"]`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const accept = () => act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
const consent = { size: "small", weight: 2, model: "model-version", github: "repo-version" };

type Submission = { workspace: string; requestId: string; action: string; data: Record<string, unknown> };
function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const user = { id: "sam", name: "Sam" };
  const atom = { id: "atom", kind: "atom", creator: user.id, audience: "private", name: "Build", project: "app",
    size: "small", state: "stopped", harness: "claude_code", modelProvider: "anthropic" } as cloud.Machine;
  const w = { id: "team", name: "Studio", plan: "plus", members: [user],
    machines: [atom, { ...atom, id: "other", name: "Other", creator: "guest" }, { ...atom, id: "shared", name: "Shared", audience: "workspace" }],
    projects: [{ id: "app", repo: "sam/app", creator: user.id, audience: "private", branch: "trunk", setupVersion: 3 }] } as cloud.Workspace;
  const overview: cloud.Overview = { user, workspaces: [w], hosted: { setup: true, checkout: true, enrollment: true }, privateTasks: true, workflows: true, compute: false,
    sizes: [{ id: "small", weight: 2, cpu: 2, ram: 8 }], plans: [{ id: "plus", name: "Plus", minutes: 30000, dollars: 20 }],
    local: false, demo: false, providers: [], connections: ["anthropic", "github"], agents: { claude_code: ["anthropic"] },
    versions: { anthropic: consent.model, github: consent.github } };
  vi.spyOn(cloud, "useCloudAccount").mockReturnValue({ w: undefined, overview, ready: false, hasSession: true, signup: null, plan: undefined });
  vi.spyOn(cloud, "loadOverview").mockResolvedValue(overview);
  const request = vi.spyOn(cloud, "request");
  const submissions = (action: string) => request.mock.calls.filter(([path, body]) =>
    path === "workflows/submit" && (body as Submission).action === action).map(([, body]) => body as Submission);
  const render = () => act(async () => root.render(<CloudTaskRows w={w} search="" selected="" />));
  return { w, atom, overview, request, submissions, render };
}

it("keeps older hosted profiles and sandbox workers on private tasks only", async () => {
  const { atom, overview, request, render } = fixture();
  for (const profile of [{ workflows: undefined }, { workflows: false }, { workflows: true, hosted: undefined }]) {
    Object.assign(overview, profile);
    await render();
    expect(button("New private task")).toBeDefined();
    expect(document.body.textContent).not.toMatch(/Atom|Build|Automations|Private reviews/);
    expect(cloud.isCloudConversation(atom, overview)).toBe(false);
  }
  expect(request).not.toHaveBeenCalled();
});

it("creates a private Atom by name and resumes a stopped Atom even when its saved chat is stale", async () => {
  const { w, atom, overview, request, render } = fixture();
  const opened = vi.spyOn(cloud.openCloudTask, "emit");
  let action = "create";
  request.mockImplementation(async (path, data) => {
    if (path === "desktop/read") return { stale: true, working: true, messages: [], tasks: [] };
    if (path === "desktop/receipt") return { ...data, action, state: "succeeded", taskId: atom.id };
    return { state: "queued" };
  });
  await render();
  expect(document.body.textContent).not.toMatch(/Other|Shared/);
  expect(cloud.isCloudConversation(atom, overview)).toBe(true);
  expect(cloud.isCloudConversation(atom, { ...overview, hosted: undefined })).toBe(false);
  await click("New private Atom");
  expect(document.querySelector('[aria-label="Atom name"]')?.getAttribute("maxlength")).toBe("80");
  await fill("Atom name", "Build");
  await click("Create private Atom");
  expect(request).toHaveBeenCalledWith("desktop/create", expect.objectContaining({ project: "app", prompt: "Build", kind: "atom", size: "small" }));
  expect(opened).toHaveBeenCalledWith("atom");
  action = "reply";
  await act(async () => root.render(<CloudTaskChat w={w} m={atom} overview={overview} close={vi.fn()} />));
  await fill("Message", "Check the build");
  await click("Resume and send");
  expect(request).toHaveBeenCalledWith("desktop/reply", expect.objectContaining({ id: "atom", prompt: "Check the build", delivery: undefined }));
  expect(request.mock.calls.every(([path]) => path.startsWith("desktop/"))).toBe(true);
});

it("pins setup on an interval Atom schedule, recovers a lost run receipt and shows history without resubmitting", async () => {
  const { request, render, submissions } = fixture();
  let offline = true;
  let job: Record<string, unknown> | undefined;
  request.mockImplementation(async (path, body) => {
    if (path === "workflows/receipt") {
      if (offline) throw new Error("Disconnected");
      return { state: "succeeded", result: { id: "run" } };
    }
    const { action, data } = body as Submission;
    if (action === "scheduleCreate") job = { ...data, id: "job", state: "Active", creator: "sam", history: [] };
    if (action === "scheduleRun") {
      job!.history = [{ state: "Completed", started: 1000, reason: "Build passed" }];
      throw new Error("Lost ack");
    }
    if (action === "schedulePause") job!.state = "Paused";
    if (action === "scheduleEnable") job!.state = "Active";
    return { state: "succeeded", result: action === "scheduleList" ? job ? [structuredClone(job)] : [] : { id: "job" } };
  });
  await render();
  await click("Automations");
  await click("New automation");
  await fill("Name", "Daily build");
  await fill("Instructions", "Check for failures");
  await choose("Run destination", "Build");
  await choose("Trigger", "Schedule");
  await choose("Frequency", "Hourly");
  expect(button("Create automation")!.disabled).toBe(true);
  await accept();
  await click("Create automation");
  expect(submissions("scheduleCreate")[0].data).toMatchObject({ runner: "sam", atom: "atom", trigger: { type: "interval" },
    interval: 3600, expectedSetup: 3, expectedBranch: "trunk", consent });
  expect(submissions("scheduleCreate")[0].data).not.toHaveProperty("project");
  await click("Run now");
  const [{ requestId, data }] = submissions("scheduleRun");
  expect(data).toEqual({ id: "job" });
  expect(button("Check receipt")).toBeDefined();
  expect(localStorage.getItem(localStorage.key(0)!)).toBe(JSON.stringify(requestId));
  await click("Close");
  offline = false;
  await click("Automations");
  expect(request).toHaveBeenCalledWith("workflows/receipt", { requestId, workspace: "team" });
  expect(submissions("scheduleRun")).toHaveLength(1);
  expect(document.body.textContent).toContain("Build passed");
  expect(localStorage.length).toBe(0);
  await click("Pause");
  await accept();
  await click("Resume");
  expect(submissions("scheduleEnable")[0].data).toEqual({ id: "job", expectedSetup: 3, expectedBranch: "trunk", consent });
  expect(request.mock.calls.every(([path]) => path.startsWith("workflows/"))).toBe(true);
});

it("clears a terminal 410 receipt without retrying the mutation", async () => {
  const { request, render, submissions } = fixture();
  request.mockImplementation(async (path, body) => {
    if (path === "workflows/receipt") throw Object.assign(new Error("Expired"), { status: 410 });
    if ((body as Submission).action === "scheduleList") return { state: "succeeded", result: [] };
    throw new Error("Lost ack");
  });
  await render();
  await click("Automations");
  await click("New automation");
  await fill("Name", "Check tests");
  await fill("Instructions", "Check for failures");
  await accept();
  await click("Create automation");
  expect(document.body.textContent).toContain("Receipt expired. Refresh the history");
  expect(button("Check receipt")).toBeUndefined();
  expect(localStorage.length).toBe(0);
  expect(submissions("scheduleCreate")).toHaveLength(1);
});

it("polls queued and claimed receipts with one ID, keeps the draft on failure and asks for fresh consent after a rate change", async () => {
  const { request, render, submissions, overview } = fixture();
  request.mockImplementation(async (path, body) => {
    if (path === "workflows/receipt") return { state: "claimed", status: null };
    if ((body as Submission).action === "scheduleList") return { state: "succeeded", result: [] };
    return { state: "queued", status: null };
  });
  await render();
  await click("Automations");
  await click("New automation");
  await fill("Name", "Manual build");
  await fill("Instructions", "Private instructions");
  await accept();
  vi.useFakeTimers();
  await click("Create automation");
  const [{ data, requestId }] = submissions("scheduleCreate");
  expect(data).toMatchObject({ project: "app", expectedBranch: "trunk", expectedSetup: 3, trigger: { type: "manual" }, consent });
  expect(data).not.toHaveProperty("requestId");
  expect(localStorage.getItem(localStorage.key(0)!)).toBe(JSON.stringify(requestId));
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(request).toHaveBeenLastCalledWith("workflows/receipt", { workspace: "team", requestId });
  request.mockResolvedValueOnce({ state: "failed", status: 409 });
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(request).toHaveBeenLastCalledWith("workflows/receipt", { workspace: "team", requestId });
  expect(submissions("scheduleCreate")).toHaveLength(1);
  expect(document.body.textContent).toContain("machine rate");
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="Instructions"]')?.value).toBe("Private instructions");
  overview.sizes[0].weight = 3;
  await render();
  expect(button("Create automation")!.disabled).toBe(true);
});

it("only exposes the signed webhook secret in the delivery dialog when advertised", async () => {
  const { request, render, overview } = fixture();
  overview.automationEvents = true;
  request.mockImplementation(async (_, body) => ({ state: "succeeded", result: (body as Submission).action === "scheduleList" ?
    [] : { endpoint: "https://example.test/events/demo", signingSecret: "fixture-signing-secret" } }));
  await render();
  await click("Automations");
  await click("New automation");
  await fill("Name", "On event");
  await fill("Instructions", "Check the event");
  await choose("Trigger", "Webhook");
  await accept();
  const stored = vi.spyOn(Storage.prototype, "setItem");
  await click("Create automation");
  expect(document.querySelector<HTMLInputElement>('[aria-label="Signing secret"]')?.type).toBe("password");
  expect(JSON.stringify(stored.mock.calls)).not.toContain("fixture-signing-secret");
  await click("Done");
  expect(document.querySelector('[aria-label="Signing secret"]')).toBeNull();
});

it("sends only a versioned private review policy, supports manual review and triage, and turns it off", async () => {
  const { request, render, submissions } = fixture();
  const settings = { enabled: false, mode: "off", history: [] as object[], findings: [] as object[] };
  request.mockImplementation(async (_, body) => {
    const { data } = body as Submission;
    if ("enabled" in data) Object.assign(settings, data);
    if (data.run) {
      settings.history = [{ id: "run", pr: 7, sha: "abc", started: 1, state: "Completed" }];
      settings.findings = [{ id: "note", body: "Fix the boundary check", pr: 7, sha: "abc", path: "app.ts", line: 3, status: "open" }];
    }
    return { state: "succeeded", result: structuredClone(settings) };
  });
  await render();
  await click("Private reviews");
  await choose("Review mode", "Manual only");
  expect(document.body.textContent).toContain("2× workspace minutes");
  expect(button("Turn on reviews")!.disabled).toBe(true);
  await accept();
  await click("Turn on reviews");
  const saved = submissions("reviewSettings")[1].data;
  expect(saved).toMatchObject({ enabled: true, mode: "manual", cap: 5, project: "app", expectedSetup: 3, consent,
    harness: "claude_code", provider: "anthropic" });
  expect(saved).not.toHaveProperty("publish");
  await fill("pr", "7");
  await click("Review PR");
  expect(document.body.textContent).toContain("Fix the boundary check");
  expect(document.body.textContent).not.toMatch(/publish|post to GitHub/i);
  await choose("Status for #7 app.ts:3", "Resolved");
  await choose("Review mode", "Off");
  await click("Turn off");
  expect(submissions("reviewSettings").slice(2).map(s => s.data)).toEqual([
    { project: "app", run: 7 }, { project: "app", finding: "note", status: "resolved" }, { project: "app", enabled: false },
  ]);
  expect(request.mock.calls.every(([path]) => path === "workflows/submit")).toBe(true);
});
