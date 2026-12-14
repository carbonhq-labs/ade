// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useComposerTask } from "./useComposerTask";
import { cloudDialog, openCloudSettings, request } from "@/lib/workspaceCloud";

vi.mock("@/lib/workspaceCloud", () => ({
  cloudDialog: { emit: vi.fn() },
  openCloudSettings: { emit: vi.fn() },
  request: vi.fn(),
  loadOverview: vi.fn(async () => {}),
  useCloudAccount: () => ({
    w: { id: "studio", plan: "plus", projects: [], defaultSharing: "private", mySharing: "inherit" },
    plan: { id: "plus" }, ready: true,
    overview: {
      user: { id: "author" }, workspaces: [], agents: { claude_code: ["anthropic"], codex: ["openai"] },
      connections: ["anthropic"], sizes: [{ id: "small", plan: "plus" }, { id: "xlarge", plan: "pro" }],
    },
  }),
}));

it("starts a projectless Cloud task once with the selected settings and no stale local branch", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  onTestFinished(async () => {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  const error = vi.fn();
  let task!: ReturnType<typeof useComposerTask>;
  function Composer() {
    task = useComposerTask({ projects: [], path: null, local: true, update: vi.fn(), error,
      branches: { current: "main", branches: ["main"], worktreeBases: ["origin/main"], defaultBase: "origin/main", dirty: 0 } });
    return null;
  }
  await act(() => root.render(<Composer />));
  await act(() => task.destination.select(true));
  expect(task.destination.active).toBe(true);
  await act(async () => { expect(await task.sendCloud("Hello", "codex", {})).toBe(false); });
  expect(openCloudSettings.emit).toHaveBeenCalledWith("accounts");
  expect(cloudDialog.emit).not.toHaveBeenCalled();
  await act(() => task.change({ size: "xlarge" }));
  await act(async () => { expect(await task.sendCloud("Hello", "claude_code", {})).toBe(false); });
  expect(request).not.toHaveBeenCalled();
  await act(() => task.change({ size: "small", audience: "specific", users: ["reader"], tags: ["Design"] }));
  const settings = { model: "sonnet", effort: "high", fast: true, permissionMode: "plan" };
  vi.mocked(request).mockResolvedValueOnce({ id: "machine" });
  await act(async () => {
    const send = () => task.sendCloud("Hello", "claude_code", settings);
    expect(await Promise.all([send(), send()])).toEqual([true, false]);
  });
  expect(request).toHaveBeenCalledExactlyOnceWith("create", {
    name: "Hello", workspace: "studio", kind: "task", project: undefined, branch: undefined,
    size: "small", audience: "specific", users: ["reader"], harness: "claude_code",
    modelProvider: "anthropic", labels: { folders: [], tags: ["Design"] }, ...settings,
  });
  expect(cloudDialog.emit).toHaveBeenCalledWith({ machine: "machine" });
  expect(task.destination.active).toBe(false);
});

it("opens Projects in Settings with the unlinked local checkout", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  onTestFinished(async () => {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
  });
  let task!: ReturnType<typeof useComposerTask>;
  function Composer() {
    task = useComposerTask({ projects: [], path: "/tmp/atlas", local: true, update: vi.fn(), error: vi.fn(), branches: null });
    return null;
  }
  await act(() => root.render(<Composer />));
  await act(() => task.destination.select(true));
  expect(openCloudSettings.emit).toHaveBeenCalledWith(expect.objectContaining({ projects: true, localPath: "/tmp/atlas" }));
  expect(task.destination.active).toBe(false);
});
