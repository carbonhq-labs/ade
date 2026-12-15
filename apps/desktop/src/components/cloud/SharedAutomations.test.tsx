// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { SharedAutomations } from "./SharedAutomations";

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const button = (label: string) => [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent) === label);
const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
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
  await act(async () => {
    const field = input(label)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function approve() {
  await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
}

const base = { id: "job", creator: "sam", runner: "alex", size: "small", provider: "openai", harness: "codex",
  name: "Review", prompt: "Check for regressions", state: "Active", cap: 4, history: [], trigger: { type: "manual" } };
const endpoint = "https://example.test/events/fixture";
const consent = { size: "small", weight: 1, model: "first", github: "git" };
async function fixture(jobs: object[] = [], flags: object = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const user = { id: "alex", name: "Alex", email: "alex@example.test" };
  const w = { id: "studio", name: "Studio", plan: "plus", members: [user, { id: "sam", name: "Sam", email: "sam@example.test" }],
    projects: [], machines: [{ id: "atom", name: "Build", kind: "atom", creator: user.id, harness: "claude_code", size: "large", modelProvider: "anthropic" }] } as unknown as cloud.Workspace;
  const overview = { user, automationEvents: true, agents: { codex: ["openai"] }, connections: ["openai", "anthropic", "github"],
    versions: { openai: "first", anthropic: "second", github: "git" },
    sizes: [{ id: "small", weight: 1, ram: 4, cpu: 1 }, { id: "large", weight: 2, ram: 8, cpu: 2 }], ...flags } as unknown as cloud.Overview;
  vi.spyOn(cloud, "useCloudAccount").mockReturnValue({ overview, w, ready: true, hasSession: true, signup: null, plan: undefined });
  const request = vi.spyOn(cloud, "request").mockImplementation(async action => action === "scheduleList" ? structuredClone(jobs) : { id: "job" });
  const calls = (action: string) => request.mock.calls.filter(([name]) => name === action).map(([, body]) => body);
  const render = () => act(async () => root.render(<SharedAutomations copy={jobs.length ? undefined : base} />));
  await render();
  if (!overview.preview) await click(jobs.length ? "Workspace automations" : "Share a copy");
  return { calls, request, overview, render };
}

it("binds GitHub filters, limits and consent to the request and shows the secret only until Done", async () => {
  const { calls, request, overview, render } = await fixture();
  await choose("Trigger", "GitHub");
  await choose("Event", "pull_request");
  await fill("Repository", "studio/ui");
  await fill("Action", "opened");
  await fill("Branch", "main");
  await fill("Author", "alex");
  await fill("Label", "design");
  await fill("Text contains", ".*");
  await choose("While running", "Queue new runs");
  await choose("Retries", "2 retries");
  expect(button("Create automation")!.disabled).toBe(true);
  await approve();
  overview.versions.github = "replaced";
  await render();
  expect(button("Create automation")!.disabled).toBe(true);
  await approve();
  request.mockRejectedValueOnce(new Error("Connection lost"));
  await click("Create automation");
  expect(document.body.textContent).toContain("Connection lost");
  request.mockResolvedValueOnce({ id: "job", endpoint, signingSecret: "fixture" });
  await click("Create automation");
  const [first, retry] = calls("scheduleCreate");
  expect(first).toMatchObject({ requestId: expect.stringMatching(/^[\da-f-]{36}$/), concurrency: "queue", retries: 2,
    consent: { ...consent, github: "replaced" }, trigger: { type: "github", repo: "studio/ui", event: "pull_request", action: "opened",
      branch: "main", label: "design", author: "alex", contains: ".*" } });
  expect(retry).toEqual(first);
  expect(input("Signing secret")?.type).toBe("password");
  expect(input("Endpoint")?.value).toBe(endpoint);
  expect(button("Close")).toBeUndefined();
  await click("Done");
  expect(input("Signing secret")).toBeNull();
});

it("drops Slack credentials and consent when the creator delegates to another runner", async () => {
  const { calls } = await fixture();
  await choose("Trigger", "Slack");
  await fill("Team ID", "T123456");
  await fill("Channel ID", "C123456");
  await fill("Author ID", "U123456");
  await fill("Slack signing secret", "not-a-secret");
  await approve();
  await choose("Runner", "Sam");
  expect(input("Slack signing secret")).toBeNull();
  await click("Request acceptance");
  const [body] = calls("scheduleCreate");
  expect(body).toMatchObject({ runner: "sam", trigger: { type: "slack", team: "T123456", channel: "C123456", author: "U123456" } });
  expect(body).not.toHaveProperty("consent");
  expect(body).not.toHaveProperty("slackSecret");
  expect(JSON.stringify(body)).not.toContain("not-a-secret");
});

it("removes impossible GitHub filters from both the form and the submitted event", async () => {
  const { calls } = await fixture();
  await choose("Trigger", "GitHub");
  await fill("Repository", "studio/ui");
  expect(input("Action")).toBeNull();
  expect(input("Label")).toBeNull();
  await fill("Branch", "main");
  await choose("Event", "issue_comment");
  expect(input("Branch")).toBeNull();
  await fill("Label", "design");
  await fill("Action", "created");
  await fill("Author", "alex");
  await choose("Event", "check_run");
  expect(input("Label")).toBeNull();
  expect(input("Branch")?.value).toBe("");
  await choose("Event", "push");
  expect(input("Action")).toBeNull();
  await approve();
  await click("Create automation");
  expect(calls("scheduleCreate")[0]).toHaveProperty("trigger", { type: "github", repo: "studio/ui", event: "push", author: "alex" });
});

it("requires the runner’s Slack secret and uses the Atom’s own connection and size", async () => {
  const { calls, request } = await fixture([{ ...base, state: "Pending", atom: "atom", trigger: { type: "slack", channel: "C123456", team: "T123456" } }]);
  expect(document.body.textContent).toContain("Anyone with access to this Atom");
  await approve();
  await click("Accept and use my connection");
  expect(calls("scheduleEnable")).toHaveLength(0);
  await fill("Slack signing secret", "example");
  request.mockResolvedValueOnce({ id: "job", endpoint });
  await click("Accept and use my connection");
  expect(calls("scheduleEnable")).toEqual([{ workspace: "studio", id: "job", slackSecret: "example",
    consent: { size: "large", weight: 2, model: "second", github: "git" } }]);
  expect(input("Endpoint")?.value).toBe(endpoint);
  expect(input("Signing secret")).toBeNull();
});

it("clears source-specific fields on switching and explains signed webhooks", async () => {
  const { request, calls } = await fixture();
  await choose("Trigger", "GitHub");
  await fill("Repository", "studio/ui");
  await choose("Trigger", "Webhook");
  await fill("Text contains", "incident");
  await choose("Run destination", "Build");
  await approve();
  request.mockResolvedValueOnce({ id: "job", endpoint, signingSecret: "fixture" });
  await click("Create automation");
  expect(calls("scheduleCreate")[0]).toMatchObject({ atom: "atom", provider: "anthropic", consent: { size: "large", weight: 2, model: "second" } });
  expect(calls("scheduleCreate")[0]).toHaveProperty("trigger", { type: "webhook", contains: "incident" });
  expect(document.body.textContent).toContain("X-Carbon-Signature");
});

it("reuses a manual request ID after failure and refreshes history immediately on success", async () => {
  const jobs: object[] = [base];
  const { calls, request } = await fixture(jobs);
  request.mockRejectedValueOnce(new Error("Offline"));
  await click("Run now");
  jobs[0] = { ...base, queued: 2, history: [{ id: "run", started: 123, finished: 129, source: "manual", attempt: 2, state: "Failed", reason: "No capacity" }] };
  const before = calls("scheduleList").length;
  await click("Run now");
  expect(calls("scheduleList").length).toBeGreaterThan(before);
  expect(calls("scheduleRun")).toHaveLength(2);
  expect(calls("scheduleRun")[0]).toHaveProperty("requestId", expect.stringMatching(/^[\da-f-]{36}$/));
  expect(calls("scheduleRun")[1]).toEqual(calls("scheduleRun")[0]);
  expect(document.body.textContent).toContain("2 queued");
  expect(document.body.textContent).toContain("Failed · manual · Attempt 2");
  expect(document.body.textContent).toContain("No capacity");
  expect(document.body.textContent).not.toContain("Next run");
  await click("Run now");
  expect(calls("scheduleRun")[2]).not.toEqual(calls("scheduleRun")[1]);
});

it("does not offer manual runs or show endpoints to other members", async () => {
  await fixture([{ ...base, runner: "sam", trigger: { type: "webhook" }, endpoint }]);
  expect(button("Run now")).toBeUndefined();
  expect(input("Endpoint")).toBeNull();
});

it("permits manual runs without advertising paid rates or external sources on a local demo", async () => {
  const { calls } = await fixture([], { demo: true, local: true, automationEvents: false });
  await choose("Trigger", "Manual");
  expect(button("Frequency")).toBeUndefined();
  expect(document.body.textContent).not.toContain("×");
  expect(document.body.textContent).toContain("require a private server");
  await approve();
  await click("Create automation");
  expect(calls("scheduleCreate")[0]).toMatchObject({ consent, trigger: { type: "manual" }, retries: 0, concurrency: "skip" });
});

it("guards the form and dialog against duplicate submission while a create is pending", async () => {
  const { request, calls } = await fixture();
  let finish!: (value: { id: string }) => void;
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await approve();
  await click("Create automation");
  expect(document.querySelector("fieldset")?.disabled).toBe(true);
  expect(button("Close")).toBeUndefined();
  await click("Create automation");
  expect(calls("scheduleCreate")).toHaveLength(1);
  await act(async () => finish({ id: "created" }));
  expect(button("New automation")).toBeDefined();
});

it("blocks preview even if the account looks ready", async () => {
  const { request } = await fixture([], { preview: true });
  expect(button("Share a copy")).toBeUndefined();
  expect(request).not.toHaveBeenCalled();
});
