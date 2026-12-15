// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { getSession, setSessions } from "@/lib/sessionStore";
import { noteSession, qualify } from "@/lib/transport";
import type { AgentEvent, SessionIndexItem } from "@/types/events";
import { useSessions } from "./useSessions";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  invoke: (cmd: string, args: Request) => bridge(cmd, args),
}));

type Request = { server: string; cmd: string; args: Record<string, unknown> };
const bridge = vi.fn<(cmd: string, args: Request) => Promise<unknown>>();

it("switches on the conversation's machine immediately and keeps the loaded transcript", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  onTestFinished(async () => {
    await act(async () => root.unmount());
    setSessions([]);
    vi.unstubAllGlobals();
  });
  const sessionId = crypto.randomUUID();
  const ts = new Date().toISOString();
  const item: SessionIndexItem = {
    sessionId, harness: "claude_code", model: "opus", permissionMode: "manual", fast: false,
    title: "hello", titleLocked: false, created: ts, modified: ts, effort: null, branch: null,
    worktreeName: null, worktreeRemoved: false, parentSessionId: null, forkFrom: null, threadId: null,
    pinned: false, hidden: false, aside: false, continueOff: false,
    cwd: "/project", projectPath: "/project", archived: false, status: "idle", issues: [],
  };
  const cwd = qualify(item.cwd, "remote");
  noteSession(sessionId, "remote");
  const events: AgentEvent[] = [{
    sessionId, harness: item.harness, id: "hello", seq: 0, ts, turnId: null, subagent: null,
    payload: { type: "assistant_text", text: "hello", block: null },
  }];
  setSessions([{ ...item, cwd, projectPath: cwd, events, olderBefore: null }]);
  const calls: Request[] = [];
  let finish!: () => void;
  bridge.mockImplementation(async (cmd, request) => {
    if (cmd !== "server_invoke") return [];
    calls.push(request);
    if (request.cmd === "switch_session_agent") {
      await new Promise<void>(resolve => { finish = resolve; });
      return { ...item, harness: "codex", model: "gpt56_sol", threadId: "new" };
    }
    return [];
  });
  let app!: ReturnType<typeof useSessions>;
  function Composer() {
    app = useSessions();
    return null;
  }
  await act(async () => root.render(<Composer />));
  await act(async () => { await app.handleSelectSessionIndexItem(sessionId); });
  await act(async () => app.setHarness("codex"));
  expect(app.switchingAgents[sessionId]).toBe("codex");
  expect(calls.filter(c => c.cmd === "switch_session_agent")).toMatchObject([{
    server: "remote", args: { sessionId, pick: { from: "claude_code", harness: "codex" } },
  }]);
  await act(async () => finish());
  expect(app.switchingAgents[sessionId]).toBeUndefined();
  expect(app.harness).toBe("codex");
  expect(app.modelId).toBe("gpt56_sol");
  expect(app.selectedSession).toMatchObject({ sessionId, cwd, harness: "codex", threadId: "new" });
  bridge.mockImplementation(async (cmd, request) => {
    if (cmd !== "server_invoke" || request.cmd !== "switch_session_agent") return [];
    return { ...item, ...(request.args.pick as object) };
  });
  await act(async () => app.setPermissionMode("auto"));
  await act(async () => app.setHarness("pi"));
  expect(app.permissionMode).toBe("bypassPermissions");
  await act(async () => app.setHarness("claude_code"));
  expect(app.permissionMode).toBe("auto");
  await act(async () => app.setPermissionMode("plan"));
  await act(async () => app.setHarness("codex"));
  expect(app.permissionMode).toBe("manual");
  expect(getSession(sessionId)?.events).toBe(events);
  expect(calls.some(c => c.cmd === "send_msg")).toBe(false);
});
