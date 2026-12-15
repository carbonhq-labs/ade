// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { setSessions } from "@/lib/sessionStore";
import type { AgentEvent, Harness, SessionSnapshot } from "@/types/events";
import { invoke } from "@/lib/transport";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ComposerToolbar from "./ComposerToolbar";
import ConversationMachine from "./ConversationMachine";
import { FloatingComposerCard, DEFAULT_FLOATING_SIZE } from "@/components/chat/FloatingComposer";
import ChatInput from "@/components/ChatInput";
import { TooltipProvider } from "@/components/ui/tooltip";

vi.mock("@/lib/transport", async (original) => ({ ...await original<typeof import("@/lib/transport")>(), invoke: vi.fn() }));
vi.mock("@/lib/servers", () => ({
  useServers: () => [],
  useLocalServer: () => ({ status: "connected" }),
  serverName: () => "This Mac",
}));
vi.mock("@/hooks/useEnabledAgents", () => ({ useEnabledAgents: () => ["claude_code", "codex", "pi"] }));
vi.mock("@/hooks/useAgentAvailability", () => ({
  useAgentAvailability: () => [{ harness: "pi", available: false }],
}));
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
  setSessions([]);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function label() {
  return container.querySelector('[role="img"][aria-label^="Context"]')?.getAttribute("aria-label");
}

async function renderToolbar(
  sessionId: string | null,
  contextUsage: { used: number; max: number } | null = null,
  conversation?: { branch: string | null; tokens?: number; switchingTo?: Harness },
  busy = true,
  onHarnessChange = vi.fn(),
  floating?: "folded" | "expanded",
) {
  const toolbar = <ComposerToolbar
    server="local" harness="claude_code" models={[]} modelId="opus" effort={null} fast={false}
    fastNote={null} loadingModels={false} permissionMode="auto" projects={[]} projectPath={null}
    branches={null} branch={null} pendingBranch={null} useWorktree={false} busy={busy}
    sessionId={sessionId} isNewSession={!sessionId} contextUsage={contextUsage}
    onHarnessChange={onHarnessChange} onModelChange={vi.fn()} onFastChange={vi.fn()} onRefreshModels={vi.fn()}
    onReloadModels={vi.fn()} onSeedProvider={vi.fn()} onPermissionModeChange={vi.fn()}
    onSelectProject={vi.fn()} onAttachProject={vi.fn()} onSelectBranch={vi.fn()} onOpenBranches={vi.fn()}
    onConfirmBranchSwitch={vi.fn()} onCancelBranchSwitch={vi.fn()} onToggleWorktree={vi.fn()}
    {...(conversation ? { conversation } : { onAttach: vi.fn() })}
  />;
  await act(() => root.render(<TooltipProvider>{floating ? (
    <FloatingComposerCard heading="Test" busy={busy} session={sessionId!} stored={DEFAULT_FLOATING_SIZE}
      hidden={false} expanded={floating === "expanded"} transcript={() => "Transcript"}
      setHidden={vi.fn()} setExpanded={vi.fn()} setStored={vi.fn()}
      composer={<ChatInput floating sessionId={sessionId} toolbar={toolbar} onSend={vi.fn()}
        inlineContext={<button type="button">+</button>} dictation={<button type="button">Mic</button>} />}
    />
  ) : toolbar}</TooltipProvider>));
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

it("shows session totals separately from context and follows the latest reported cost", async () => {
  const turn = (costUsd: number, ts = "2026-12-02") =>
    ({ ts, payload: { type: "turn_completed", usage: { costUsd } } }) as AgentEvent;
  const session = { sessionId: "chat", created: "2026-12-01", events: [turn(3, "2026-11-30")] } as SessionSnapshot;
  setSessions([session]);
  await renderToolbar("chat", { used: 40, max: 100 }, { branch: "main", tokens: 2_600_000 });
  expect(container.querySelector('[aria-label="This Mac · connected"]')).toBeTruthy();
  expect(container.querySelector('[aria-label="Context 40% full"]')).toBeTruthy();
  expect(container.querySelector('[aria-label="Attach files"]')).toBeNull();
  expect(container.textContent).toContain("main");
  expect(container.textContent).toContain("2.6M tokens");
  expect(container.textContent).toContain("$10.40");
  expect(container.textContent).not.toContain("≈");

  await act(() => setSessions([{ ...session, events: [
    turn(0.42), turn(1.27), { ...turn(2.5), subagent: { id: "child" } } as AgentEvent,
  ] }]));
  expect(container.textContent).toContain("$1.27");

  await renderToolbar("other", { used: 1, max: 100 }, { branch: null });
  expect(container.textContent).not.toMatch(/main|tokens|\$/);
});

it("keeps the machine menu available during a turn and only offers destinations once idle", async () => {
  const select = vi.fn();
  const choices = [{ name: "Cloud", select }];
  const render = (blocked?: string) => act(() => root.render(
    <TooltipProvider><ConversationMachine server="local" menu={{ choices, blocked }} /></TooltipProvider>,
  ));
  await render("Wait for this turn to finish before moving.");
  const button = container.querySelector("button")!;
  await act(() => { button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(document.body.textContent).toContain("Wait for this turn");
  expect(document.body.querySelector('[role="menuitem"]')).toBeNull();
  await render();
  const trigger = document.body.querySelector<HTMLElement>('[role="menuitem"]')!;
  await act(() => { trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); });
  const device = document.body.querySelector<HTMLElement>('[data-slot="dropdown-menu-item"]')!;
  expect(device.textContent).toBe("Cloud");
  expect(select).not.toHaveBeenCalled();
  await act(() => device.click());
  expect(select).toHaveBeenCalledWith("Cloud");
});

it("offers installed agents from the conversation model picker only while idle", async () => {
  const change = vi.fn();
  const options = { branch: "main" };
  await renderToolbar("chat", { used: 1, max: 100 }, options, true, change);
  const button = container.querySelector<HTMLButtonElement>("[data-composer-model]")!;
  await act(() => { button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  const agent = (label: string) => document.body.querySelector<HTMLButtonElement>(`[role=radio][aria-label^="${label}"]`)!;
  expect(agent("Codex").disabled).toBe(true);
  await renderToolbar("chat", { used: 1, max: 100 }, options, false, change);
  expect(agent("pi").disabled).toBe(true);
  await act(() => agent("Codex").click());
  expect(change).toHaveBeenCalledWith("codex");
  await renderToolbar("chat", { used: 1, max: 100 }, { ...options, switchingTo: "codex" }, false, change);
  expect(agent("Codex").getAttribute("aria-checked")).toBe("true");
  expect(agent("Claude Code").disabled).toBe(true);
  expect(document.body.textContent).toContain("Switching agent…");
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps the full toolbar when folding and expanding the conversation", async () => {
  const options = { branch: "main", tokens: 2_600_000 };
  const usage = { used: 1, max: 100 };
  await renderToolbar("chat", usage, options, false, vi.fn(), "folded");
  const model = container.querySelector("[data-composer-model]");
  expect(model).toBeTruthy();
  expect(container.querySelector(".conversation-machine")).not.toBeNull();
  expect(container.textContent).toContain("main");
  expect(container.textContent).toContain("2.6M tokens");
  expect(container.textContent).toContain("$10.40");
  expect(label()).toBe("Context 1% full");
  const row = container.querySelector(".floating-controls")!;
  expect(row.firstElementChild?.textContent).toBe("+");
  expect(row.lastElementChild?.textContent).toBe("Mic");
  expect(row.contains(model)).toBe(true);
  expect(row.contains(container.querySelector("[contenteditable]"))).toBe(false);
  const footer = row.querySelector("[data-composer-toolbar]")?.textContent;

  await renderToolbar("chat", usage, options, false, vi.fn(), "expanded");
  expect(container.querySelector("[data-composer-model]")).toBe(model);
  expect(container.querySelector(".conversation-machine")).not.toBeNull();
  expect(label()).toBe("Context 1% full");
  expect(container.querySelector(".floating-controls")).toBe(row);
  expect(row.querySelector("[data-composer-toolbar]")?.textContent).toBe(footer);
  await renderToolbar("chat", usage, options, false);
  expect(container.textContent).toBe(footer);
});
