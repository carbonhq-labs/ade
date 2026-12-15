// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { CloudApiKeys } from "./CloudApiKeys";

const button = (label: string) => [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent) === label);
const input = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
const click = (label: string) => act(async () => (button(label) ?? input(label)).click());
async function fill(name: string, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(name), value);
    input(name).dispatchEvent(new Event("input", { bubbles: true }));
  });
}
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
});

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const project = { id: "web", repo: "studio/web", branch: "main", setupVersion: 3, copyVersion: "v2" };
  const w = { id: "studio", name: "Studio", plan: "plus", projects: [project, { ...project, id: "old", archived: 1 }] } as cloud.Workspace;
  const overview: cloud.Overview = {
    user: { id: "alex", name: "Alex" }, apiAccess: true, agents: { pi: ["anthropic", "openai"] },
    connections: ["github", "openai"], versions: { openai: "v1", github: "v4" },
    sizes: [{ id: "offline", ram: 16, cpu: 4, weight: 4, available: false }, { id: "large", ram: 32, cpu: 8, weight: 12, plan: "pro" },
      { id: "medium", cpu: 2, ram: 8, weight: 2 }],
    local: false, demo: false, plans: [], workspaces: [w], providers: [],
  };
  const key = { id: "id", name: "Report", created: 1, lastUsed: null, expires: 10, scopes: ["usage:read"] };
  const request = vi.spyOn(cloud, "request").mockResolvedValue({ keys: [key] });
  const render = () => act(async () => root.render(<CloudApiKeys w={w} overview={overview} />));
  async function start() {
    await render();
    await click("New key");
    await fill("name", "  Nightly  ");
  }
  return { overview, w, project, key, render, start, request };
}

it("keeps keys off unsupported servers and allows an inactive member to revoke expired keys", async () => {
  const { overview, w, render, request } = fixture();
  overview.preview = true;
  await render();
  overview.preview = false;
  delete overview.apiAccess;
  await render();
  expect(request).not.toHaveBeenCalled();
  overview.apiAccess = true;
  w.plan = null;
  await render();
  expect(button("New key")!.disabled).toBe(true);
  expect(document.body.textContent).toContain("Never used · Expired");
  await click("Revoke Report");
  await click("Cancel");
  expect(request.mock.calls).toEqual([["apiKeyList", { workspace: "studio" }]]);
  await click("Revoke Report");
  await click("Confirm revoke");
  expect(request).toHaveBeenLastCalledWith("apiKeyRevoke", { workspace: "studio", id: "id" });
  expect(button("Revoke Report")).toBeUndefined();
});

it("recovers from a failed list and keeps a failed revocation visible without echoing the response", async () => {
  const { request, render } = fixture();
  request.mockRejectedValueOnce(new Error("Private response"));
  await render();
  expect(document.body.textContent).not.toContain("Private response");
  await click("Retry");
  await click("Revoke Report");
  request.mockRejectedValueOnce(new Error("Private response"));
  await click("Confirm revoke");
  expect(document.body.textContent).not.toContain("Private response");
  expect(document.body.textContent).toContain("Couldn’t revoke");
  await click("Confirm revoke");
  expect(document.body.textContent).not.toContain("Report");
});

it("requires an explicit choice across projects and binds only task access to it", async () => {
  const { w, request, start, key } = fixture();
  w.projects.push({ ...w.projects[0], id: "shop", name: "Shop" });
  await start();
  await click("tasks:events");
  await click("usage:read");
  expect(input("confirm").disabled).toBe(true);
  await choose("Project", "Shop");
  await click("confirm");
  request.mockResolvedValueOnce({ key, token: "placeholder" });
  await click("Create key");
  expect(request).toHaveBeenLastCalledWith("apiKeyCreate", {
    workspace: "studio", project: "shop", name: "Nightly", days: 7, scopes: ["tasks:events", "usage:read"],
  });
});

it("binds write consent to the connected agent, available size, setup and combined daily cap", async () => {
  const { overview, project, request, start, render, key } = fixture();
  await start();
  await choose("Expires in", "30 days");
  await click("tasks:create");
  await click("tasks:reply");
  expect(document.body.textContent).toContain("project variables");
  expect(button("Create key")!.disabled).toBe(true);
  for (const invalid of ["0", "101", "1.5"]) {
    await fill("dailyLimit", invalid);
    expect(input("confirm").disabled).toBe(true);
  }
  await fill("dailyLimit", "10");
  await click("confirm");
  expect(button("Create key")!.disabled).toBe(false);
  project.setupVersion++;
  await render();
  expect(input("confirm").checked).toBe(false);
  await click("confirm");
  overview.versions.github = "v5";
  await render();
  expect(input("confirm").checked).toBe(false);
  await click("confirm");
  request.mockResolvedValueOnce({ key, token: "placeholder" });
  await click("Create key");
  expect(request).toHaveBeenLastCalledWith("apiKeyCreate", {
    workspace: "studio", project: "web", name: "Nightly", days: 30, scopes: ["tasks:create", "tasks:reply"],
    size: "medium", harness: "pi", modelProvider: "openai", dailyLimit: 10,
    consent: { model: "v1", github: "v5", weight: 2, setup: 4, copy: "v2", branch: "main" },
  });
});

it("requires GitHub for repository writes except on local servers", async () => {
  const { overview, start, render } = fixture();
  delete overview.versions.github;
  overview.connections = ["openai"];
  await start();
  await click("tasks:events");
  expect(input("confirm").disabled).toBe(false);
  await click("tasks:create");
  expect(input("confirm").disabled).toBe(true);
  expect(document.body.textContent).toContain("Connect GitHub");
  overview.local = true;
  await render();
  expect(input("confirm").disabled).toBe(false);
});

it("allows folder replies without a new machine or GitHub and blocks a disconnected model", async () => {
  const { overview, w, request, start, render, key } = fixture();
  overview.sizes = [];
  overview.versions = { openai: "v1" };
  overview.connections = ["openai"];
  w.projects = [{ ...w.projects[0], repo: "", name: "Folder", copyVersion: null, branch: undefined, setupVersion: null }];
  await start();
  await click("tasks:reply");
  expect(button("New task size")).toBeUndefined();
  overview.connections = [];
  await render();
  expect(button("Create key")!.disabled).toBe(true);
  overview.connections = ["openai"];
  await render();
  await click("confirm");
  request.mockResolvedValueOnce({ key, token: "placeholder" });
  await click("Create key");
  expect(request).toHaveBeenLastCalledWith("apiKeyCreate", {
    workspace: "studio", project: "web", name: "Nightly", days: 7, scopes: ["tasks:reply"],
    harness: "pi", modelProvider: "openai", dailyLimit: 5,
    consent: { model: "v1", github: null, weight: null, setup: 0, copy: null, branch: "" },
  });
});

it.each(["tasks:events", "usage:read"])("omits unrelated permissions and write options for %s, and only copies on request", async scope => {
  const { request, start, key } = fixture();
  const copy = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  await start();
  await click("tasks:create");
  await click("tasks:create");
  await click(scope);
  expect(!!button("Project")).toBe(scope === "tasks:events");
  expect(button("Agent and connection")).toBeUndefined();
  await click("confirm");
  const token = crypto.randomUUID();
  request.mockResolvedValueOnce({ key: { ...key, scopes: [scope] }, token });
  await click("Create key");
  expect(request).toHaveBeenLastCalledWith("apiKeyCreate", {
    workspace: "studio", name: "Nightly", days: 7, scopes: [scope], ...(scope === "tasks:events" && { project: "web" }),
  });
  expect(document.body.innerHTML.includes(token)).toBe(false);
  expect(document.body.textContent).toContain(scope === "tasks:events" ? "GET /api/v1/tasks/:id/events" : "GET /api/v1/usage");
  expect(document.body.textContent).not.toContain("POST /api/v1/tasks");
  expect(copy).not.toHaveBeenCalled();
  copy.mockRejectedValueOnce(new Error("Denied"));
  await click("Copy key");
  expect(document.body.textContent).toContain("Couldn’t copy");
  await click("Copy key");
  expect(copy.mock.lastCall?.[0] === token).toBe(true);
  await click("Dismiss");
  expect(button("Copy key")).toBeUndefined();
  expect(request).toHaveBeenLastCalledWith("apiKeyList", { workspace: "studio" });
});

it("stops offering a project when archived and never carries a key across accounts or workspaces", async () => {
  const { overview, w, render, request, start, key } = fixture();
  await start();
  await click("tasks:events");
  await click("confirm");
  w.projects[0].archived = 1;
  await render();
  expect(button("Create key")!.disabled).toBe(true);
  await click("tasks:events");
  await click("usage:read");
  await click("confirm");
  request.mockResolvedValueOnce({ key, token: "placeholder" });
  await click("Create key");
  expect(button("Copy key")).toBeDefined();
  overview.user = { id: "sam", name: "Sam" };
  await render();
  expect(button("Copy key")).toBeUndefined();
  await start();
  await click("usage:read");
  await click("confirm");
  let resolve!: (result: unknown) => void;
  request.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await click("Create key");
  w.id = "other";
  await render();
  await act(async () => resolve({ key, token: "placeholder" }));
  expect(button("Copy key")).toBeUndefined();
  expect(request).toHaveBeenLastCalledWith("apiKeyList", { workspace: "other" });
});

it("drops the one-time copy when the plan ends, even if the workspace is reactivated", async () => {
  const { request, start, key, w, render } = fixture();
  await start();
  await click("usage:read");
  await click("confirm");
  request.mockResolvedValueOnce({ key, token: "placeholder" });
  await click("Create key");
  expect(button("Copy key")).toBeDefined();
  w.plan = null;
  await render();
  expect(button("Copy key")).toBeUndefined();
  w.plan = "plus";
  await render();
  expect(button("Copy key")).toBeUndefined();
});
