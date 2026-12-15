// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { Reviews } from "./Reviews";

const scope = { workspace: "studio", project: "web" };
const button = (label: string) => [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent) === label);
const input = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const click = (label: string) => act(async () => button(label)!.click());
async function choose(label: string, value: string) {
  await act(async () => { button(label)!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(o => o.textContent === value);
  await act(async () => option!.click());
}

let root: ReturnType<typeof createRoot>;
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
  const user = { id: "owner", name: "Alex", email: "alex@example.test" };
  const project = { id: "web", repo: "studio/web", creator: user.id, setupVersion: 4 };
  const w = { id: "studio", name: "Studio", plan: "plus", projects: [project] } as cloud.Workspace;
  const overview: cloud.Overview = { user, agents: { codex: ["openai"] }, connections: ["github", "openai"], projectSetup: true,
    sizes: [{ id: "large", cpu: 4, ram: 16, weight: 4, available: false }, { id: "default", cpu: 2, ram: 8, weight: 2 }],
    compute: true, local: false, demo: false, plans: [], workspaces: [w], providers: [], versions: {} };
  const filters = { base: "main", authors: "sam", labels: "hold", ignore: "WIP", paths: "docs/", instructions: "Check retries." };
  const run = { id: "r", pr: 8, sha: "abc1234", state: "Published", started: 1750000000, url: "https://github.com/studio/web/pull/8",
    coverage: { total: 3, reviewed: 2, completed: 1, passes: 2, mergeBase: "def1234", incomplete: true, skipped: [{ path: "logo.png", reason: "Binary file" }] } };
  const finding = { id: "f", pr: 8, sha: "aaa1234", path: "app.ts", line: 7, side: "LEFT", category: "bug", severity: "high",
    confidence: "confirmed", posted: true, status: "open", body: "Check <script>here</script>" };
  const settings = { enabled: true, mode: "always", threshold: "medium", investigate: false, harness: "codex", provider: "openai", cap: 3,
    expectedSetup: 4, ...filters, history: [run], findings: [finding] };
  const request = vi.spyOn(cloud, "request").mockImplementation(async (action, data) => {
    expect(action).toBe("reviewSettings");
    if (data && "status" in data) finding.status = String(data.status);
    if (data && "enabled" in data) Object.assign(settings, data);
    return structuredClone(settings);
  });
  const render = () => act(async () => root.render(<Reviews w={w} overview={overview} />));
  return { render, overview, settings, request, project, filters, run, finding };
}

it("saves policy, filters and setup version only with publishing consent, without running setup", async () => {
  const { render, overview, settings, request, filters } = fixture();
  settings.mode = "off"; settings.enabled = false;
  await render();
  expect(document.body.textContent).toContain("Owner: Alex");
  expect(document.body.textContent).toContain("2× workspace minutes");
  await choose("Review mode", "Once per PR");
  await choose("Minimum severity to post", "High only");
  await act(async () => input("investigate").click());
  expect(button("Turn on reviews")!.disabled).toBe(true);
  expect(request.mock.calls).toEqual([["reviewSettings", scope]]);
  await act(async () => input("publish").click());
  await click("Turn on reviews");
  expect(request).toHaveBeenLastCalledWith("reviewSettings", { ...scope, ...filters, enabled: true, publish: true, mode: "once", threshold: "high",
    investigate: true, harness: "codex", provider: "openai", cap: 3, expectedSetup: 4 });
  expect(input("publish").checked).toBe(false);
  overview.connections = [];
  await render();
  await choose("Review mode", "Off");
  await click("Turn off");
  expect(request).toHaveBeenLastCalledWith("reviewSettings", expect.objectContaining({ enabled: false, mode: "off", publish: false }));
});

it.each(["manual", "always", "once"])("supports explicit runs and idempotent rechecks in %s mode", async mode => {
  const { render, settings, request } = fixture();
  settings.mode = mode;
  await render();
  input("pr").value = "13";
  await click("Review PR");
  const first = request.mock.calls.at(-1)![1] as { requestId: string };
  expect(first).toEqual({ ...scope, run: 13, requestId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  request.mockRejectedValueOnce(new Error("Connection lost"));
  await click("Recheck #8");
  const retry = request.mock.calls.at(-1)![1];
  expect(retry).toEqual({ ...scope, run: 8, requestId: expect.any(String) });
  expect(retry).not.toMatchObject({ requestId: first.requestId });
  await click("Recheck #8");
  expect(request).toHaveBeenLastCalledWith("reviewSettings", retry);
});

it("shows skipped files and stale findings, with Carbon-only triage", async () => {
  const { render, request, run, settings } = fixture();
  settings.history.push({ ...run, id: "older", state: "Superseded", url: "https://github.com.fake/path" });
  await render();
  for (const text of ["2/3 files reviewed", "1/2 passes", "Incomplete coverage", "logo.png", "Binary file", "Superseded", "app.ts:7 (old)",
    "high bug", "Confirmed", "Outdated", "Posted to GitHub", "Triage stays in Carbon", "Check <script>here</script>"]) expect(document.body.textContent).toContain(text);
  expect(document.querySelector("script")).toBeNull();
  expect(document.body.textContent?.match(/View on GitHub/g)).toHaveLength(1);
  for (const label of ["Resolved", "Irrelevant", "Open"]) {
    await choose("Status for #8 app.ts:7", label);
    expect(request).toHaveBeenLastCalledWith("reviewSettings", { ...scope, finding: "f", status: label.toLowerCase() });
  }
});

it("refreshes active passes without losing form edits, and stops when finished", async () => {
  vi.useFakeTimers();
  const { render, run, request } = fixture();
  run.state = "Reviewing";
  await render();
  expect(button("Recheck #8")).toBeUndefined();
  input("pr").value = "8";
  await click("Review PR");
  expect(document.body.textContent).toContain("already in progress");
  expect(request).toHaveBeenCalledTimes(1);
  input("cap").value = "9";
  run.state = "Published";
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(button("Recheck #8")).toBeDefined();
  expect(input("cap").value).toBe("9");
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(request).toHaveBeenCalledTimes(2);
});

it("never reuses setup consent for a changed version", async () => {
  const { render, project, request } = fixture();
  await render();
  await act(async () => input("publish").click());
  expect(button("Save changes")!.disabled).toBe(false);
  project.setupVersion++;
  await render();
  expect(button("Save changes")!.disabled).toBe(true);
  expect(input("publish").checked).toBe(false);
  expect(button("Review PR")).toBeUndefined();
  await act(async () => input("publish").click());
  await click("Save changes");
  expect(request).toHaveBeenLastCalledWith("reviewSettings", expect.objectContaining({ expectedSetup: 5 }));
  expect(button("Review PR")).toBeDefined();
});

it("keeps simulated reviews separate and blocks hosted previews and stale setup", async () => {
  const { render, overview, project, request } = fixture();
  overview.local = true; overview.demo = true;
  await render();
  expect(button("Simulate review")).toBeDefined();
  expect(button("View on GitHub")).toBeUndefined();
  expect(document.body.textContent).not.toContain("Posted to GitHub");
  await click("Simulate review");
  expect(request).toHaveBeenLastCalledWith("reviewSettings", { ...scope, run: 1, requestId: expect.any(String) });
  project.setupVersion++;
  await render();
  expect(button("Simulate review")).toBeUndefined();
  expect(document.body.textContent).toContain("Project setup changed");
  overview.local = false; overview.preview = true;
  await render();
  expect(input("publish")).toBeNull();
  expect(button("Review PR")).toBeUndefined();
  expect(button("Recheck #8")).toBeUndefined();
});

it("only offers projects owned by the signed-in user", async () => {
  const { render, project, request } = fixture();
  project.creator = "other";
  await render();
  expect(button("Add project")).toBeDefined();
  expect(request).not.toHaveBeenCalled();
});

it("binds review consent to the displayed machine rate and both connections", async () => {
  const { render, overview, request } = fixture();
  overview.checkoutReviews = true;
  overview.versions = { github: "first", openai: "model" };
  await render();
  await act(async () => input("publish").click());
  overview.versions.github = "second";
  await render();
  expect(input("publish").checked).toBe(false);
  await act(async () => input("publish").click());
  await click("Save changes");
  expect(request).toHaveBeenLastCalledWith("reviewSettings", expect.objectContaining({
    consent: { size: "default", weight: 2, github: "second", model: "model" },
  }));
});
