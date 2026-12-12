// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Harness } from "@/types/events";

vi.mock("@/lib/acpAgents", () => ({
  isAcp: (harness: string) => harness.startsWith("acp:"),
  setAcpAgentEnabled: vi.fn(),
  useAcpAgents: () => [],
}));

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(() => root?.unmount());
  root = undefined;
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  localStorage.clear();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("keeps a usable Windows picker and remote fx when fx was the only enabled agent", async () => {
  vi.stubGlobal("navigator", { platform: "Win32" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true });
  localStorage.setItem("ade.disabledAgents", JSON.stringify(["claude_code", "codex", "grok", "pi", "vibe"]));
  const { useEnabledAgents, setAgentEnabled } = await import("./useEnabledAgents");
  let local: Harness[] = [], remote: Harness[] = [];
  function Pickers() {
    local = useEnabledAgents("local");
    remote = useEnabledAgents("remote");
    return null;
  }
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() => root?.render(createElement(Pickers)));
  expect(local).toEqual(["claude_code", "codex", "pi", "vibe", "grok"]);
  expect(remote).toEqual(["fx"]);
  for (const agent of ["claude_code", "pi", "vibe", "grok"] as const) {
    await act(() => setAgentEnabled(agent, false));
  }
  expect(local).toEqual(["codex"]);
  expect(remote).toContain("fx");
  await act(() => setAgentEnabled("codex", false));
  expect(local).toEqual(["codex"]);
  expect(remote).toContain("fx");
});
