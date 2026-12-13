import { beforeEach, expect, it, vi } from "vitest";
import { canvasWindowPart, useCanvasWindow, waitForCanvasEditor, type WindowRequest } from "@/lib/canvasWindow";
import { canvasKey } from "@/lib/canvasFile";
import { openCanvasDocument } from "@/components/canvases/useCanvasDocument";
import { invoke } from "@/lib/transport";
import { useCanvasDesktop } from "./useCanvasDesktop";

vi.mock("@/lib/canvasWindow", async importOriginal => ({
  ...await importOriginal<typeof import("@/lib/canvasWindow")>(),
  useCanvasWindow: vi.fn(),
  waitForCanvasEditor: vi.fn(),
  canvasWindowPart: vi.fn(() => "selected"),
}));

vi.mock("@/lib/transport", () => ({ invoke: vi.fn() }));

const active = { project: "/repo", folder: "mobile", name: "checkout" };

beforeEach(() => {
  vi.clearAllMocks();
});

async function request(command: WindowRequest["command"], canvas: string | null = null, session_id?: string) {
  const ui = {
    visible: true,
    library: { active, refresh: vi.fn() },
  } as unknown as Parameters<typeof useCanvasDesktop>[0];
  useCanvasDesktop(ui);
  const [[handle]] = vi.mocked(useCanvasWindow).mock.calls;
  return handle({ project: active.project, folder: "", canvas, command, session_id });
}

it("reports the actual canvas for a session acting on the active editor", async () => {
  const tool = { group: "view", args: { op: "tool", tool: "Pen" } } as const;
  await expect(request(tool, null, "session")).resolves.toEqual({ usedCanvas: active, canvasResult: "selected" });
  await expect(request(tool)).resolves.toBe("selected");
  await expect(request(tool, "missing", "session")).rejects.toThrow("Open the target canvas");
});

it("refreshing the library ignores a supplied canvas name", async () => {
  await expect(request({ group: "view", args: { op: "refresh" } }, "missing", "session")).resolves.toBeUndefined();
});

it("opens Design beside the task on an explicit canvas view open command", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ canvases: [{ ...active, archived: false }] });
  const openBeside = vi.fn(() => true);
  useCanvasDesktop({
    visible: false, visibleSession: "task", library: { active: null }, openBeside,
  } as unknown as Parameters<typeof useCanvasDesktop>[0]);
  const [[handle]] = vi.mocked(useCanvasWindow).mock.calls;
  await expect(handle({
    project: active.project, folder: active.folder, canvas: active.name, session_id: "task",
    command: { group: "view", args: { op: "open" } },
  })).resolves.toMatchObject({ usedCanvas: active });
  expect(openBeside).toHaveBeenCalledExactlyOnceWith("task", active);
  expect(waitForCanvasEditor).toHaveBeenCalledExactlyOnceWith(canvasKey(active), true);
});

it("preflights a fresh canvas with its selected harness and reports the actual send destination", async () => {
  vi.mocked(invoke).mockResolvedValue({ status: "ready", prompt: "normal generation task" });
  const send = vi.fn().mockResolvedValue("replacement-image-agent");
  useCanvasDesktop({
    visible: true, harness: "codex", library: { active }, dock: { active: "fresh-image-agent" }, send,
  } as unknown as Parameters<typeof useCanvasDesktop>[0]);
  const handle = vi.mocked(useCanvasWindow).mock.calls.at(-1)![0];
  await expect(handle({ project: active.project, folder: active.folder, canvas: active.name,
    session_id: "requester", command: { group: "generate", args: { prompt: "fixture", accept_plan_usage: true, layer: null, fill: null } },
  })).resolves.toEqual({ usedCanvas: active, canvasResult: { status: "submitted", submitted: true, saved: false, sessionId: "replacement-image-agent" } });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("canvas_generate_image", expect.objectContaining({ sessionId: "fresh-image-agent", harness: "codex" }));
  expect(send).toHaveBeenCalledExactlyOnceWith("normal generation task");
});

it("does not preflight or send an unacknowledged generation request", async () => {
  const send = vi.fn();
  useCanvasDesktop({ visible: true, library: { active }, dock: { active: "agent" }, send } as unknown as Parameters<typeof useCanvasDesktop>[0]);
  const handle = vi.mocked(useCanvasWindow).mock.calls.at(-1)![0];
  await expect(handle({ project: active.project, folder: active.folder, canvas: active.name,
    command: { group: "generate", args: { prompt: "fixture", accept_plan_usage: false, layer: null, fill: null } },
  })).rejects.toThrow("normal task");
  expect(invoke).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

it("routes commands to the visible session board and ignores a hidden library editor", async () => {
  const file = { ...active, name: "session board" };
  const ui = { visible: false, library: { active }, sessionCanvas: file } as unknown as Parameters<typeof useCanvasDesktop>[0];
  const command = { group: "view", args: { op: "tool", tool: "Hand" } } as const;
  const req = { project: file.project, canvas: file.name, folder: file.folder, command };
  useCanvasDesktop(ui);
  const handle = vi.mocked(useCanvasWindow).mock.calls.at(-1)![0];
  await expect(handle({ ...req, command: { group: "view", args: { op: "state" } } })).resolves.toMatchObject({
    active: file, editor: "selected", visible: true, library: null,
  });
  await expect(handle(req)).resolves.toBe("selected");
  expect(canvasWindowPart).toHaveBeenLastCalledWith("editor", req, true);
  await expect(handle({ ...req, canvas: active.name })).rejects.toThrow("Open the target canvas");
  useCanvasDesktop({ ...ui, sessionCanvas: null });
  const hidden = vi.mocked(useCanvasWindow).mock.calls.at(-1)![0];
  await expect(hidden(req)).rejects.toThrow("Open the target canvas");
});


it.each([
  ["ask", { group: "view", args: { op: "annotate", note: "Move this", x: 0, y: 0, width: 10, height: 10 } }],
  ["markup", { group: "comment", args: { op: "send", id: "pin" } }],
] as const)("routes %s to the visible editor after synchronizing its file", async (part, command) => {
  const file = { ...active, name: "session board" };
  const sync = vi.spyOn(openCanvasDocument(file), "synchronize").mockResolvedValue(undefined);
  try {
    useCanvasDesktop({ visible: false, library: { active }, sessionCanvas: file } as Parameters<typeof useCanvasDesktop>[0]);
    const req = { ...file, canvas: file.name, command };
    const handle = vi.mocked(useCanvasWindow).mock.calls.at(-1)![0];
    await expect(handle(req)).resolves.toBe("selected");
    expect(sync).toHaveBeenCalledOnce();
    expect(canvasWindowPart).toHaveBeenLastCalledWith(part, req, true);
  } finally {
    sync.mockRestore();
  }
});
