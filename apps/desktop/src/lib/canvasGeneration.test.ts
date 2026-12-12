import { describe, expect, it, vi } from "vitest";
import { submitCanvasGeneration } from "./canvasGeneration";

describe("explicit canvas generation submission", () => {
  it("submits one normal task after preflight and does not claim a saved image", async () => {
    const preflight = vi.fn().mockResolvedValue({ status: "ready", prompt: "generation task" });
    const send = vi.fn().mockResolvedValue("session");
    expect(await submitCanvasGeneration(preflight, send)).toEqual({
      status: "submitted", submitted: true, saved: false, sessionId: "session",
    });
    expect(preflight).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledExactlyOnceWith("generation task");
  });
  it("reports the replacement conversation returned by send", async () => {
    const receipt = await submitCanvasGeneration(async () => ({ status: "ready", prompt: "task" }), async () => "replacement-session");
    expect(receipt.sessionId).toBe("replacement-session");
    expect(receipt.saved).toBe(false);
  });
  it("rejects a stale sender without an actual destination receipt", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    await expect(submitCanvasGeneration(async () => ({ status: "ready", prompt: "task" }), send)).rejects.toThrow("Inspect the conversation");
  });
  it("does not send when capability or login preflight fails", async () => {
    const send = vi.fn();
    await expect(submitCanvasGeneration(async () => { throw Error("logged out"); }, send)).rejects.toThrow("logged out");
    expect(send).not.toHaveBeenCalled();
  });
  it("rejects stale preflight replies before submission", async () => {
    const send = vi.fn();
    await expect(submitCanvasGeneration(async () => ({ status: "saved", prompt: "" }), send)).rejects.toThrow("Update Carbon");
    expect(send).not.toHaveBeenCalled();
  });
  it("does not issue a submitted receipt when sending fails", async () => {
    await expect(submitCanvasGeneration(async () => ({ status: "ready", prompt: "task" }), async () => { throw Error("send failed"); })).rejects.toThrow("send failed");
  });
});
