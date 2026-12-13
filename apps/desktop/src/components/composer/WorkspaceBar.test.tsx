// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { readDraft, writeDraft } from "@/hooks/useDraft";
import { useSessions } from "@/hooks/useSessions";
import WorkspaceBar from "./WorkspaceBar";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  invoke: (cmd: string, request: Request) => cmd === "server_invoke" ? bridge(request) : [],
}));

type Request = { cmd: string; args: Record<string, unknown> };
const project = { path: "/app", name: "App", space: null, lastSelected: "", folders: [], pinned: false, icon: null, color: null };
const tree = { path: "/trees/review", branch: "topic" };
const bridge = vi.fn(({ cmd }: Request) => {
  if (cmd === "list_projects") return [project];
  if (cmd.endsWith("_branches")) return { branches: ["main"], current: "main", dirty: 0 };
  if (cmd === "list_worktrees") return [tree];
  if (cmd === "send_msg") return { issues: [], snapshot: null };
  return [];
});

it("keeps setup editable and sends a restored draft in the selected checkout without switching branches", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const key = "draft:review";
  onTestFinished(async () => {
    await act(() => root.unmount());
    host.remove();
    writeDraft(key, "");
    vi.unstubAllGlobals();
  });
  let app!: ReturnType<typeof useSessions>;
  function Composer() {
    app = useSessions();
    return <TooltipProvider>
      <WorkspaceBar projects={app.machineProjects} projectPath={app.projectPath} draftKey={key}
        onSelectProject={app.handleSelectProject} onAttachProject={vi.fn()} branches={app.branches}
        branch={app.branch} onSelectBranch={app.handleSelectBranch} onOpenBranches={app.refreshBranches}
        pendingBranch={null} onConfirmBranchSwitch={vi.fn()} onCancelBranchSwitch={vi.fn()}
        existingWorktree={app.existingWorktree} selectExistingWorktree={app.selectExistingWorktree}
        useWorktree={app.useWorktree} setUseWorktree={app.setUseWorktree} />
    </TooltipProvider>;
  }
  const click = async (text: string) => {
    const button = [...document.querySelectorAll("button")].find(b =>
      b.textContent.startsWith(text) || b.getAttribute("aria-label")?.startsWith(text));
    await act(async () => button!.click());
  };
  await act(async () => root.render(<Composer />));
  writeDraft(key, "Keep this.");
  await click("Ask Carbon to set up");
  const prompt = readDraft(key);
  expect(prompt).toMatch(/^Keep this\..*carbon\.json/s);
  expect(bridge.mock.calls.some(([r]) => r.cmd === "send_msg")).toBe(false);
  await click("Run on,");
  await click("Existing worktree");
  await click("topic");
  expect(app.existingWorktree).toEqual(tree);
  expect(host.querySelector('[aria-label^="Switch branches"]')).toBeNull();
  await act(async () => app.handleSelectProject(null));
  expect(app.existingWorktree).toBeNull();
  await act(async () => app.restoreDraftControls({
    id: "review", projectPath: project.path, existingWorktree: tree, prompt,
    useWorktree: false, fast: false, harness: app.harness, permissionMode: app.permissionMode,
    model: app.modelId, effort: app.effort, created: "",
  }));
  expect(host.textContent).toContain("topic");
  await act(async () => { expect(await app.handleSendMsg(prompt)).toBe(true); });
  const commands = bridge.mock.calls.map(([r]) => r);
  expect(commands.some(r => r.cmd === "checkout_branch")).toBe(false);
  expect(commands.find(r => r.cmd === "send_msg")?.args).toMatchObject({
    cwd: project.path, existingWorktree: tree.path, branch: tree.branch, useWorktree: false, baseRef: null,
  });
  await act(async () => app.handleNewSession());
  expect(app.existingWorktree).toBeNull();
});
