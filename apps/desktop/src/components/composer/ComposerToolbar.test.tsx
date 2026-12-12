// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@/lib/transport";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ComposerToolbar from "./ComposerToolbar";
import { TooltipProvider } from "@/components/ui/tooltip";

vi.mock("@/lib/transport", async (original) => ({ ...await original<typeof import("@/lib/transport")>(), invoke: vi.fn() }));
vi.mock("./ModelSelector", () => ({ default: () => null }));
vi.mock("./PermissionSelector", () => ({ default: () => null, offersPermissionModes: () => false }));
vi.mock("./ProjectSelector", () => ({ default: () => null }));
vi.mock("@/components/ShortcutKeys", () => ({ default: () => null }));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
  vi.mocked(invoke).mockReset();
});

afterEach(async () => {
  await act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function label() {
  return container.querySelector('[role="img"]')?.getAttribute("aria-label");
}

async function renderToolbar(sessionId: string | null, contextUsage: { used: number; max: number } | null = null) {
  await act(() => root.render(<TooltipProvider><ComposerToolbar
    server="local" harness="claude_code" models={[]} modelId="opus" effort={null} fast={false}
    fastNote={null} loadingModels={false} permissionMode="auto" projects={[]} projectPath={null}
    branches={null} branch={null} pendingBranch={null} useWorktree={false} busy={true}
    sessionId={sessionId} isNewSession={!sessionId} contextUsage={contextUsage}
    onHarnessChange={vi.fn()} onModelChange={vi.fn()} onFastChange={vi.fn()} onRefreshModels={vi.fn()}
    onReloadModels={vi.fn()} onSeedProvider={vi.fn()} onPermissionModeChange={vi.fn()}
    onSelectProject={vi.fn()} onAttachProject={vi.fn()} onSelectBranch={vi.fn()} onOpenBranches={vi.fn()}
    onConfirmBranchSwitch={vi.fn()} onCancelBranchSwitch={vi.fn()} onToggleWorktree={vi.fn()} onAttach={vi.fn()}
  /></TooltipProvider>));
}

it("shows a real reading when available and omits the meter for drafts", async () => {
  vi.mocked(invoke).mockResolvedValue(null);
  await renderToolbar("running");
  expect(label()).toBe("Context usage unavailable");
  await renderToolbar("running", { used: 40000, max: 200000 });
  expect(label()).toBe("Context 20% full");
  await renderToolbar(null);
  expect(label()).toBeUndefined();
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("polls during the first turn and ignores the old session's late reply", async () => {
  let reply!: (result: { usedTokens: number; maxTokens: number }) => void;
  vi.mocked(invoke)
    .mockResolvedValueOnce({ usedTokens: 10, maxTokens: 100 })
    .mockReturnValueOnce(new Promise(resolve => { reply = resolve; }))
    .mockResolvedValueOnce(null);

  await renderToolbar("first");
  expect(label()).toBe("Context 10% full");
  await act(() => vi.advanceTimersByTimeAsync(15000));
  expect(invoke).toHaveBeenNthCalledWith(2, "context_breakdown", { sessionId: "first" }, "local");

  await renderToolbar("second");
  expect(invoke).toHaveBeenNthCalledWith(3, "context_breakdown", { sessionId: "second" }, "local");
  await act(() => reply({ usedTokens: 90, maxTokens: 100 }));
  expect(label()).toBe("Context usage unavailable");

  await renderToolbar(null);
  await act(() => vi.advanceTimersByTimeAsync(30000));
  expect(invoke).toHaveBeenCalledTimes(3);
});
