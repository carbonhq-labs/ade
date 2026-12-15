// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { defaults, setTaskPreferences } from "@/lib/taskPreferences";
import { useSessions } from "./useSessions";

const { invoke, events } = vi.hoisted(() => ({
  invoke: vi.fn(async (_cmd: string, _args: unknown) => []),
  events: new Map<string, (frame: unknown) => void>(),
}));

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(),
  invoke,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, handler: (frame: unknown) => void) => {
    events.set(name, handler);
    return () => events.delete(name);
  },
}));

it("sends one desktop notification per local request and completion while Carbon is in the background", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  onTestFinished(async () => {
    await act(async () => root.unmount());
    setTaskPreferences(defaults);
    vi.unstubAllGlobals();
  });
  function Sessions() {
    useSessions();
    return null;
  }
  await act(async () => root.render(<Sessions />));
  window.dispatchEvent(new Event("blur"));
  const sessionId = crypto.randomUUID();
  const emit = (event: string, payload: object) => act(async () => {
    events.get("server_event")!({ payload: { server: "local", event, payload: { sessionId, ...payload } } });
  });
  await emit("agent_event", { payload: { type: "permission_requested", requestId: "a" } });
  await emit("agent_event", { payload: { type: "questions_asked", requestId: "b" } });
  await emit("session_status", { status: "completed" });
  setTaskPreferences({ desktop: false });
  await emit("session_status", { status: "completed" });

  expect(invoke.mock.calls.filter(([cmd]) => cmd === "notify_session")).toEqual([
    ["notify_session", { sessionId, kind: "asking", title: "Needs permission", body: "" }],
    ["notify_session", { sessionId, kind: "asking", title: "Needs an answer", body: "" }],
    ["notify_session", { sessionId, kind: "completed", title: "Done", body: "" }],
  ]);
});
