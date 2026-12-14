// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { LOCAL_MACHINE } from "@/lib/platform";
import ProjectSelector from "@/components/composer/ProjectSelector";
import WorkspaceDialog from "./WorkspaceDialog";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719"));
vi.mock("@/lib/servers", () => ({ useServers: () => [], serverName: () => "This computer" }));

it("hides Cloud for signed-out and Free accounts even when the legacy picker is available", async ({ onTestFinished }) => {
  const { request, loadOverview, signOut, cloudDialog } = await import("@/lib/workspaceCloud");
  vi.stubGlobal("fetch", async () => Response.json({
    user: { id: "me" }, plans: [], agents: {}, connections: [], workspaces: [],
  }, { headers: { "set-auth-token": "fixture" } }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    await signOut();
    host.remove();
    vi.unstubAllGlobals();
  });
  await act(async () => root.render(<TooltipProvider>
    <ProjectSelector projects={[]} value={null} onSelect={vi.fn()} onAttached={vi.fn()} cloud={{ state: null, start: vi.fn(), cancel: vi.fn() }}
      workspace={{ checkout: "New worktree", controls: () => null }} />
    <WorkspaceDialog />
  </TooltipProvider>));
  await act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="Run on, ${LOCAL_MACHINE}"]`)!.click());
  expect(document.body.textContent).toContain("Machine");
  expect(document.body.textContent).not.toContain("Cloud");
  await act(async () => { await request("api/auth/sign-in/email", {}); await loadOverview(); });
  await act(async () => cloudDialog.emit({ kind: "task" }));
  expect(document.body.textContent).not.toContain("Cloud");
  expect(document.querySelector('[role="dialog"]:not([aria-label="Run on"])')).toBeNull();
});

it("requires a provider in Settings before starting tasks and closes the dialog when access is lost", async ({ onTestFinished }) => {
  const { ProviderSettings } = await import("./Connections");
  const { cloudDialog, openCloudSettings, signOut, request, loadOverview } = await import("@/lib/workspaceCloud");
  const calls: [string, Record<string, unknown>][] = [];
  let paid = true;
  const catalog = {
    providers: [], agents: { codex: ["openai"] }, sizes: [{ id: "small", cpu: 2, ram: 4, weight: 1 }],
    plans: [{ id: "plus", name: "Carbon Plus", minutes: 30000, dollars: 20 }],
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(String(init.body || "{}"));
    calls.push([path, body]);
    if (path === "/api/auth/sign-in/email") return Response.json({}, { headers: { "set-auth-token": "fixture" } });
    if (path === "/overview") return Response.json({
      ...catalog, user: { id: "me", name: "Ada" }, versions: {}, connections: calls.some(([p]) => p === "/connect") ? ["openai"] : ["github"],
      workspaces: [{ id: "w", owner: true, name: "Team", plan: paid ? "plus" : null, projects: [], machines: [], members: [], reserved: 0 }],
    });
    return Response.json(catalog);
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    await signOut();
    host.remove();
    vi.unstubAllGlobals();
  });
  const click = async (label: string) => {
    const button = [...document.querySelectorAll("button")].find(b => !b.closest("[hidden]") &&
      (b.getAttribute("aria-label") === label || b.textContent === label));
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
  };
  const input = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  await request("api/auth/sign-in/email", {});
  await loadOverview();
  const settings = vi.fn();
  const unsubscribe = openCloudSettings.subscribe(settings);
  onTestFinished(unsubscribe);
  await act(async () => root.render(<TooltipProvider>
    <ProjectSelector projects={[]} value={null} onSelect={vi.fn()} onAttached={vi.fn()} />
    <WorkspaceDialog /><ProviderSettings />
  </TooltipProvider>));
  await click("Run on, This computer");
  await act(async () => [...document.querySelectorAll("button")].find(button => button.textContent.startsWith("Cloud"))!.click());
  expect(settings).toHaveBeenCalledWith("accounts");
  await act(async () => cloudDialog.emit({ kind: "task" }));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await click("Connect OpenAI");
  input("key").value = "fake-api-key-for-the-test";
  await click("Save connection");
  expect(calls.filter(([path]) => path === "/connect")).toEqual([["/connect", { provider: "openai", key: "fake-api-key-for-the-test" }]]);
  await act(async () => cloudDialog.emit({ kind: "task" }));
  input("name").value = "Keep this draft";
  await click("Start task");
  expect(calls.find(([path]) => path === "/create")?.[1]).toEqual({
    workspace: "w", audience: "private", name: "Keep this draft", kind: "task", size: "small", project: "", harness: "codex", modelProvider: "openai",
  });
  await act(async () => cloudDialog.emit({ kind: "task" }));
  expect(document.querySelector('[role="dialog"]')).toBeTruthy();
  paid = false;
  await act(async () => { await loadOverview(); });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("previews a folder locally and only sends confirmed project files", async ({ onTestFinished }) => {
  const { WorkspaceProjects } = await import("./WorkspaceProjects");
  const { loadOverview, request, signOut } = await import("@/lib/workspaceCloud");
  const sent: { path: string; data: unknown }[] = [];
  const w = { id: "team", plan: "plus", defaultSharing: "private", mySharing: "inherit", members: [],
    projects: [{ id: "folder", creator: "owner", name: "Test", repo: "", audience: "private", users: [] }] };
  const overview = { user: { id: "owner" }, local: true, plans: [], sizes: [], workspaces: [w] };
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const path = new URL(input).pathname;
    sent.push({ path, data: JSON.parse(String(init.body)) });
    return Response.json(path === "/overview" ? overview : {}, { headers: { "set-auth-token": "fixture" } });
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await request("api/auth/sign-in/email", {});
  const account = await loadOverview();
  const host = document.createElement("div");
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    await signOut();
    vi.unstubAllGlobals();
  });
  let pending: Promise<void> | undefined;
  await act(async () => root.render(<TooltipProvider><WorkspaceProjects w={account.workspaces[0]} overview={account}
    launch={{}} run={fn => { pending = fn(); }} refresh={async () => {}} share={() => null} configure={() => {}} /></TooltipProvider>));
  const click = async (label: string) => act(async () => {
    const button = [...host.querySelectorAll("button")].find(b => b.textContent === label);
    expect(button, label).toBeDefined();
    button!.click();
    await pending;
  });
  await click("Settings");
  const picker = host.querySelector('input[type="file"]')!;
  const files = ["src/code.ts", ".env", "node_modules/private", "example.key"].map(path => {
    const file = new File(["hello"], path.split("/").pop()!);
    Object.defineProperty(file, "webkitRelativePath", { value: "private-local-folder/" + path });
    return file;
  });
  Object.defineProperty(picker, "files", { configurable: true, value: files });
  await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(host.textContent).toContain("src/code.ts");
  expect(host.textContent).not.toContain("private-local-folder");
  expect(sent.some(row => row.path === "/projectFiles")).toBe(false);
  await click("Confirm upload");
  expect(sent.filter(row => row.path === "/projectFiles")).toEqual([{ path: "/projectFiles",
    data: { workspace: "team", project: "folder", confirm: true, remove: false, files: [{ path: "src/code.ts", content: "aGVsbG8=" }] } }]);
});
