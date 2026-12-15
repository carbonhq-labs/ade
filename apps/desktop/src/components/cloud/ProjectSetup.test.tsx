// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { request, type Overview } from "@/lib/workspaceCloud";
import { ProjectEnvironment, type Panel } from "./ProjectEnvironment";
import type { Build, Setup } from "./ProjectSetupTypes";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719"));

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(options: { panel?: Panel; owner?: boolean; preview?: boolean; legacy?: boolean; version?: number; privateSnapshots?: boolean } = {}) {
  const project = { id: "p", name: "Example", repo: "team/frontend", creator: "a", size: "large" };
  const w = { id: "w", plan: "plus", projects: [project] };
  const overview = {
    projectSetup: !options.legacy, setupBuilds: true, compute: true, preview: options.preview,
    sizes: [{ id: "medium", ram: 8, cpu: 2, weight: 1 }, { id: "large", ram: 16, cpu: 4, weight: 2 }],
    agents: { codex: ["openai"], claude_code: ["anthropic"] }, user: { id: options.owner === false ? "b" : "a" }, workspaces: [w],
  };
  const setup: Setup = {
    version: options.version ?? 2, snapshots: false, builds: [],
    repositories: [{ repo: project.repo, branch: "main", lazy: false, scripts: { initialize: "pnpm install", refresh: "" },
      timeouts: { initialize: 300, refresh: 300 }, startup: [], commands: [] }],
    history: [2, 1].map(version => ({ version, at: 1800000000, source: "editor" })),
  };
  const personal = { setup: "echo personal", startup: "echo startup", snapshots: !!options.privateSnapshots,
    variables: ["ACCOUNT"], shared: ["TEAM"], servers: [{ name: "Docs", url: "https://example.test/mcp" }] };
  const edits: Record<string, unknown>[] = [];
  const builds: (Build & { requestId: string })[] = [];
  const close = vi.fn();
  let failBuild = false;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const path = new URL(input).pathname;
    const data = JSON.parse(String(init.body));
    if (path === "/overview") return Response.json(overview);
    if (data.edit) edits.push(data);
    if (path === "/projectConfig") return Response.json(data.edit === "setup" ? Object.assign(personal, data) : personal);
    if (path === "/projectSetup") {
      if (data.edit) {
        if (data.expected !== setup.version) return Response.json({ message: "Version changed" }, { status: 409 });
        if (data.edit === "save") {
          setup.repositories = data.repositories;
          setup.snapshots = data.snapshots;
        }
        setup.version++;
      }
      return Response.json(setup);
    }
    if (path === "/projectBuild") {
      builds.push(data);
      if (failBuild) { failBuild = false; throw new Error("Connection lost"); }
      setup.builds.unshift({ ...data, state: "building", logs: [], id: data.requestId, at: 1800000000 });
      return Response.json({ id: data.requestId });
    }
    throw new Error(path);
  });
  const account = await request<Overview>("overview", {});
  root = createRoot(document.createElement("div"));
  await act(async () => root.render(<TooltipProvider><ProjectEnvironment panel={options.panel ?? "setup"} owner={options.owner !== false}
    overview={account} w={account.workspaces[0]} project={account.workspaces[0].projects[0]} workspace={w.id} simulated={false} close={close} /></TooltipProvider>));
  return { setup, edits, builds, close, failNextBuild: () => { failBuild = true; } };
}

function button(label: string) {
  const result = [...document.querySelectorAll("button")].find(b => b.textContent === label || b.getAttribute("aria-label") === label);
  expect(result, label).toBeDefined();
  return result!;
}

async function click(label: string) {
  await act(async () => {
    const b = button(label);
    if (b.getAttribute("role") === "tab") b.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    else b.click();
  });
}

async function fill(selector: string, value: string) {
  const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("saves multiple checkouts, long scripts, ordered services and named commands together", async () => {
  const { edits } = await open();
  await fill('[aria-label="initialize timeout in seconds"]', "5400");
  expect(button("Save version").disabled).toBe(true);
  await fill('[aria-label="initialize timeout in seconds"]', "3600");
  await fill('[aria-label="Refresh script"]', "pnpm install --frozen-lockfile");
  await click("Add startup entry");
  await fill('[aria-label="startup entry 1 name"]', "web");
  await fill('[aria-label="startup entry 1 script"]', "pnpm dev");
  await fill('[aria-label="startup entry 1 port"]', "70000");
  expect(button("Save version").disabled).toBe(true);
  await fill('[aria-label="startup entry 1 port"]', "1420");
  await click("Add startup entry");
  await fill('[aria-label="startup entry 2 name"]', "prepare");
  await fill('[aria-label="startup entry 2 script"]', "pnpm build");
  await click("Move startup entry 2 up");
  await click("Add repository");
  expect(button("Save version").disabled).toBe(true);
  await fill('input[placeholder="owner/repository"]', "team/api");
  await fill('input[placeholder="Repository default"]', "stable");
  await click("Add command");
  await fill('[aria-label="command 1 name"]', "Rust check");
  await fill('[aria-label="command 1 script"]', "cargo check");
  await fill('[aria-label="command 1 timeout in seconds"]', "3600");
  await click("Snapshots");
  await click("Allow project snapshots");
  expect(button("Test build").disabled).toBe(true);
  await click("Save version");
  expect(edits).toMatchObject([{ workspace: "w", project: "p", edit: "save", expected: 2, snapshots: true, repositories: [
    { repo: "team/frontend", lazy: false, timeouts: { initialize: 3600 }, scripts: { refresh: "pnpm install --frozen-lockfile" },
      startup: [{ name: "prepare" }, { name: "web", command: "pnpm dev", port: 1420 }] },
    { repo: "team/api", branch: "stable", commands: [{ name: "Rust check", command: "cargo check", timeout: 3600 }] },
  ] }]);
  expect(button("Build and activate").disabled).toBe(false);
});

it("opts into repo files, syncs the saved version and confirms rollback", async () => {
  const { edits } = await open();
  await click("Use .carbon/setup.json");
  expect(document.querySelector('[aria-label="Initialize script"]')).toBeNull();
  await click("Save version");
  await click("Sync setup files");
  await click("History");
  await click("Roll back");
  expect(edits).toHaveLength(2);
  await click("Restore version 2");
  expect(edits).toMatchObject([
    { edit: "save", expected: 2, repositories: [{ fromFile: true, branch: "main" }] },
    { edit: "sync", expected: 3 }, { edit: "rollback", version: 2, expected: 4 },
  ]);
});

it("keeps a conflicting draft until the creator discards it and reloads the latest version", async () => {
  const { setup, close } = await open();
  await fill('[aria-label="Initialize script"]', "draft");
  setup.version++;
  await click("Save version");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Version changed");
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="Initialize script"]')?.value).toBe("draft");
  await click("Close");
  expect(close).not.toHaveBeenCalled();
  await click("Keep editing");
  await click("Discard edits");
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="Initialize script"]')?.value).toBe("pnpm install");
  expect(document.body.textContent).toContain("Version 3");
});

it("lets a member test before activation, retries a failed build and refreshes its log", async () => {
  vi.useFakeTimers();
  const { setup, builds, failNextBuild, edits } = await open({ owner: false, version: 0 });
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="Initialize script"]')?.readOnly).toBe(true);
  expect(document.body.textContent).not.toContain("Save version");
  await click("Snapshots");
  expect(button("Allow project snapshots").disabled).toBe(true);
  expect(button("Build and activate").disabled).toBe(true);
  failNextBuild();
  await click("Test build");
  await click("Test build");
  expect(builds[0]).toEqual(builds[1]);
  expect(builds[0]).toEqual({ workspace: "w", project: "p", version: 0, mode: "test", harness: "codex", size: "large", requestId: expect.any(String) });
  expect(button("Test build").disabled).toBe(true);
  Object.assign(setup.builds[0], { state: "failed", logs: ["Restore failed"] });
  await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
  expect(document.querySelector("pre")?.textContent).toBe("Restore failed");
  await click("Retry test");
  expect(builds[2].requestId).not.toBe(builds[1].requestId);
  expect(edits).toEqual([]);
});

it("keeps personal settings separate and lets members explicitly activate a private snapshot", async () => {
  const { edits, builds } = await open({ owner: false, version: 0 });
  await click("Personal");
  await fill('textarea[name="setup"]', "echo updated");
  await act(async () => document.querySelector<HTMLInputElement>('input[name="snapshots"]')!.click());
  await click("Snapshots");
  expect(button("Test build").disabled).toBe(true);
  await click("Personal");
  await click("Save personal settings");
  expect(edits).toMatchObject([{ edit: "setup", setup: "echo updated", startup: "echo startup", snapshots: true, shared: false }]);
  await click("Snapshots");
  await click("Build and activate");
  expect(builds).toMatchObject([{ mode: "activate", version: 0 }]);
});

it("does not start builds in hosted preview, even with snapshots enabled", async () => {
  const { builds } = await open({ preview: true, privateSnapshots: true });
  await click("Snapshots");
  expect(button("Build and activate").disabled).toBe(true);
  await click("Test build");
  expect(builds).toEqual([]);
});

it("retains the personal form for clouds without the setup capability", async () => {
  const { edits, close } = await open({ legacy: true });
  expect(document.querySelector('[role="tablist"]')).toBeNull();
  await click("Save");
  expect(edits).toMatchObject([{ edit: "setup", setup: "echo personal", startup: "echo startup" }]);
  expect(close).toHaveBeenCalledOnce();
});

it("keeps variable entry masked and prevents members from changing shared values", async () => {
  const { edits } = await open({ panel: "variable", owner: false });
  expect(document.querySelector<HTMLInputElement>('[name="value"]')?.type).toBe("password");
  await click("Remove ACCOUNT");
  expect(edits).toMatchObject([{ edit: "variable", shared: false, name: "ACCOUNT", remove: true }]);
  await click("Shared");
  expect(document.body.textContent).toContain("TEAM");
  expect(document.querySelector('[name="value"]')).toBeNull();
  expect(document.querySelector('[aria-label="Remove TEAM"]')).toBeNull();
});

it("keeps MCP endpoints on the personal project configuration", async () => {
  const { edits } = await open({ panel: "mcp", owner: false });
  await click("Remove Docs");
  expect(edits).toMatchObject([{ edit: "mcp", name: "Docs", remove: true, shared: false }]);
});
