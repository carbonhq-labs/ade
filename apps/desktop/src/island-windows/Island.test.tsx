// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentEvent, SessionIndexItem } from "@/types/events";

const fake = vi.hoisted(() => ({
  invoke: vi.fn(),
  listeners: new Map<string, ((event: { server: string; payload: unknown }) => void)[]>(),
  rows: [] as unknown[],
}));

vi.mock("@/lib/transport", () => ({
  LOCAL: "local",
  invoke: fake.invoke,
  noteSession: vi.fn(),
  splitPath: (path: string) => ({ server: "local", path }),
  listen: async (name: string, handler: (event: { server: string; payload: unknown }) => void) => {
    fake.listeners.set(name, [...(fake.listeners.get(name) ?? []), handler]);
    return () => { fake.listeners.set(name, (fake.listeners.get(name) ?? []).filter(listener => listener !== handler)); };
  },
}));
vi.mock("@/lib/servers", () => ({ useServers: () => [] }));
vi.mock("@/lib/secrets", () => ({ usePendingSecretSessions: () => new Set() }));
vi.mock("@/components/chat/SecretRequests", () => ({ default: () => null }));
vi.mock("@/components/chat/Markdown", () => ({ Markdown: ({ children }: { children: string }) => <p>{children}</p> }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ onDragDropEvent: async () => () => {} }) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: async () => null }));

import Island from "./Island";

const row = { sessionId: "session", harness: "codex", cwd: "C:\\Projects\\demo", projectPath: "C:\\Projects\\demo", title: "Demo", model: "model", effort: null,
  permissionMode: "manual", fast: false, status: "idle", modified: "2026-12-11T00:00:00Z", archived: false } as SessionIndexItem;

let root: ReturnType<typeof createRoot> | null = null;
afterEach(async () => { if (root) await act(async () => root?.unmount()); document.body.innerHTML = ""; vi.clearAllTimers(); });

it("creates a native local session, answers an approval and preserves a failed prompt", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  fake.invoke.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    switch (cmd) {
      case "list_projects": return [{ path: row.cwd, name: "Demo" }];
      case "agent_availability": return [{ harness: "codex", available: true, label: "Codex" }, { harness: "fx", available: true, label: "fx" }];
      case "list_models": return [{ id: "model", label: "Model", efforts: [], defaultEffort: null }];
      case "list_session_index_items": return fake.rows;
      case "live_state": return { asks: [], tasks: [], secrets: [] };
      case "island_prefs": return {};
      case "get_session_by_id": return { ...row, events: [], olderBefore: null };
      case "send_msg": fake.rows = [row]; return { snapshot: { ...row, events: [], olderBefore: null } };
      case "island_dictation": {
        if (args?.cmd !== "stop_transcription") return null;
        for (const listener of fake.listeners.get("island-error") ?? []) {
          listener({ server: "local", payload: "Could not attach the annotation." });
        }
        return { kind: "text", value: "Dictated words" };
      }
      default: return null;
    }
  });
  const node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
  await act(async () => { root!.render(<TooltipProvider><Island /></TooltipProvider>); });
  expect([...node.querySelectorAll('select[aria-label="Agent"] option')].map(option => option.textContent)).toEqual(["Codex"]);
  const input = node.querySelector('textarea[aria-label="Message"]') as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, "Build a page");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { (node.querySelector('button[aria-label="Send message"]') as HTMLButtonElement).click(); });
  expect(fake.invoke).toHaveBeenCalledWith("send_msg", expect.objectContaining({ cwd: "C:\\Projects\\demo", prompt: "Build a page", harness: "codex", isNewSession: true, useWorktree: true }), "local");

  const event: AgentEvent = { harness: "codex", ts: "2026-01-01T00:00:00Z", turnId: null, id: "approval", sessionId: "session", seq: 1, subagent: null, payload: {
    type: "permission_requested", requestId: "request", toolUseId: "tool", toolName: "PowerShell", displayName: null, title: null,
    agentId: null, blockedPath: null, decisionReason: null, decisionReasonType: null,
    description: "Create the file", input: { command: "New-Item test.txt" }, options: [{ id: "once", label: "Allow once", kind: "once", behavior: "allow" }],
  } };
  await act(async () => { for (const listener of fake.listeners.get("agent_event") ?? []) listener({ server: "local", payload: event }); });
  expect(node.textContent).toContain("New-Item test.txt");
  const allow = [...node.querySelectorAll("button")].find(button => button.textContent?.includes("Allow once"));
  expect(allow).toBeDefined();
  await act(async () => allow!.click());
  expect(fake.invoke).toHaveBeenCalledWith("respond_permission", { sessionId: "session", requestId: "request", optionId: "once" }, "local");
  expect(node.textContent).not.toContain("New-Item test.txt");

  await act(async () => { (node.querySelector('button[aria-label="Start dictation"]') as HTMLButtonElement).click(); });
  await act(async () => {
    for (const listener of fake.listeners.get("island-ink-attachment") ?? []) {
      listener({ server: "local", payload: "C:\\captures\\annotation.png" });
    }
  });
  await act(async () => { (node.querySelector('button[aria-label="Stop dictation"]') as HTMLButtonElement).click(); });
  expect(input.value).toBe("Dictated words");
  expect(node.textContent).toContain("annotation.png");
  expect(node.textContent).toContain("Could not attach the annotation.");
  expect(node.querySelector('button[aria-label="Start dictation"]')).not.toBeNull();
  fake.invoke.mockImplementationOnce(async () => { throw new Error("server disconnected"); });
  await act(async () => { (node.querySelector('button[aria-label="Send message"]') as HTMLButtonElement).click(); });
  expect(input.value).toBe("Dictated words");
  expect(node.textContent).toContain("server disconnected");
});
