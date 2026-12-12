// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import Ink from "./Ink";

const { handlers, emit } = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: unknown }) => Promise<void>>(),
  emit: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  emit,
  listen: async (name: string, handler: (event: { payload: unknown }) => Promise<void>) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: vi.fn(),
  invoke: async (command: string) => {
    if (command === "island_ink_snapshot") throw new Error("Capture unavailable");
  },
}));

it("answers a failed annotation flush and keeps its reply separate from the next recording", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  const node = document.createElement("div");
  document.body.append(node);
  const root = createRoot(node);
  try {
    await act(async () => root.render(<Ink />));
    const canvas = node.querySelector("canvas")!;
    canvas.setPointerCapture = vi.fn();
    const flush = handlers.get("island-ink-flush")!;
    await act(async () => {
      canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, shiftKey: true, button: 0 }));
      await flush({ payload: { reply: "first", request: null } });
    });
    expect(emit).toHaveBeenCalledWith("first", { error: "Error: Capture unavailable" });
    await act(async () => {
      await handlers.get("island-ink-clear")!({ payload: null });
      await flush({ payload: { reply: "second", request: null } });
    });
    expect(emit).toHaveBeenCalledWith("second", { data: { ok: true } });
    expect(emit).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    node.remove();
    vi.unstubAllGlobals();
  }
});
