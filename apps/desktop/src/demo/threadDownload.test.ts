import { afterEach, expect, it, vi } from "vitest";
import { downloadFile } from "./threadDownload";

const file = new File(["Preview checks passed"], "report.md");
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("reports the chosen filename only after the file closes", async () => {
  const write = vi.fn();
  const close = vi.fn();
  const showSaveFilePicker = vi.fn(async () => ({
    name: "report (1).md",
    createWritable: async () => new WritableStream({ write, close }),
  }));
  vi.stubGlobal("window", { showSaveFilePicker });
  expect(await downloadFile(file)).toMatchObject({ label: "Downloaded report (1).md" });
  expect(showSaveFilePicker).toHaveBeenCalledWith({ suggestedName: file.name, startIn: "downloads" });
  expect(write.mock.calls[0][0]).toBe(file);
  expect(close).toHaveBeenCalledOnce();
});

it("leaves cancellation silent", async () => {
  vi.stubGlobal("window", { showSaveFilePicker: async () => { throw new DOMException("Cancelled", "AbortError"); } });
  expect(await downloadFile(file)).toBeUndefined();
});

it("surfaces a failed save even after the write succeeds", async () => {
  vi.stubGlobal("window", { showSaveFilePicker: async () => ({
    name: file.name,
    createWritable: async () => new WritableStream({ close() { throw new Error("Disk full"); } }),
  }) });
  await expect(downloadFile(file)).rejects.toThrow("Disk full");
});

it("starts a browser download without claiming it finished", async () => {
  vi.useFakeTimers();
  const link = { click: vi.fn(), download: "", href: "" };
  vi.stubGlobal("window", {});
  vi.stubGlobal("document", { createElement: () => link });
  expect(await downloadFile(file)).toEqual({ label: "Download started", subject: file.name });
  expect(link.download).toBe(file.name);
  expect(link.click).toHaveBeenCalledOnce();
  vi.runAllTimers();
});
