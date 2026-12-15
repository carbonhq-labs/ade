// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { MachineInspect } from "./MachineInspect";

const scope = { workspace: "studio", id: "machine" };
const shell = { ...scope, terminal: "shell-id" };
const frame = { id: shell.terminal, output: btoa("$ "), offset: 2, truncated: false, closed: false };
const files = { entries: [{ directory: false, name: "hello.txt", size: 800 }], truncated: false };
const folder = { entries: [{ directory: true, name: "src", size: 0 }], truncated: true };
const button = (label: string) => [...document.querySelectorAll("button")]
  .find(b => (b.getAttribute("aria-label") ?? b.textContent) === label);
async function click(label: string) {
  expect(button(label), label).toBeDefined();
  await act(async () => button(label)!.click());
}

const term = vi.hoisted(() => ({
  input: (_: string) => {},
  resize: (_: { cols: number; rows: number }) => {},
  dispose: vi.fn(), reset: vi.fn(),
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options = {};
    host!: HTMLElement;
    open(host: HTMLElement) { this.host = host; }
    write(bytes: Uint8Array, done: () => void) {
      this.host.append(new TextDecoder().decode(bytes));
      done();
    }
    reset = term.reset;
    dispose = term.dispose;
    onData(send: typeof term.input) { term.input = send; }
    onResize(send: typeof term.resize) {
      term.resize = size => { Object.assign(this, size); send(size); };
    }
    loadAddon() {}
    focus() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));

let root: ReturnType<typeof createRoot>;
const render = async (machine = scope) => act(async () => root.render(<MachineInspect {...machine} />));
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const request = vi.spyOn(cloud, "request").mockRejectedValue(new Error("Unexpected request"));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await render();
  expect(request).not.toHaveBeenCalled();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("opens folders and text on demand, navigates back and refreshes the diff without interpreting HTML", async () => {
  const request = vi.spyOn(cloud, "request").mockResolvedValueOnce(folder).mockResolvedValueOnce(files)
    .mockResolvedValueOnce({ text: "<script>hello</script>" }).mockResolvedValueOnce(files).mockResolvedValueOnce(folder)
    .mockResolvedValueOnce({ diff: "-old\n+<img src=x>" }).mockResolvedValueOnce({ diff: "" });
  await click("Files");
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...scope, op: "list" });
  expect(document.body.textContent).toContain("Listing truncated.");
  await click("src");
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...scope, op: "list", path: "src" });
  expect(document.body.textContent).toContain("800 B");
  await click("hello.txt");
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...scope, op: "file", path: "src/hello.txt" });
  expect(document.querySelector("pre")?.textContent).toBe("<script>hello</script>");
  expect(document.querySelector("script")).toBeNull();
  await click("Back to parent folder");
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...scope, op: "list", path: "src" });
  await click("Back to parent folder");
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...scope, op: "list" });
  await click("Diff");
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...scope, op: "diff" });
  expect(document.querySelector("pre")?.textContent).toBe("-old\n+<img src=x>");
  expect(document.querySelector("img")).toBeNull();
  await click("Refresh");
  expect(document.body.textContent).toContain("No changes.");
  expect(document.body.textContent).not.toContain("-old");
});

it("drops late reads, revoked content and old machine data", async () => {
  let done!: (value: { text: string }) => void;
  const pending = new Promise(resolve => { done = resolve; });
  vi.spyOn(cloud, "request").mockResolvedValueOnce(files).mockReturnValueOnce(pending)
    .mockResolvedValueOnce({ diff: "+private" }).mockRejectedValueOnce(new Error("Access denied"))
    .mockResolvedValue({ diff: "+private" });
  await click("Files");
  await click("hello.txt");
  await click("Diff");
  await act(async () => done({ text: "late" }));
  expect(document.body.textContent).toContain("+private");
  expect(document.body.textContent).not.toContain("late");
  await click("Refresh");
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Access denied");
  expect(document.body.textContent).not.toContain("+private");
  await click("Refresh");
  await render({ ...scope, workspace: "other" });
  expect(document.body.textContent).not.toContain("+private");
  await click("Diff");
  await act(async () => { window.dispatchEvent(new Event("offline")); });
  expect(document.body.textContent).not.toContain("+private");
  await act(async () => { window.dispatchEvent(new Event("online")); });
  expect(button("Diff")?.getAttribute("aria-expanded")).toBe("false");
});

async function openShell(label = "Terminal") {
  await click(label);
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(button("Close shell")?.disabled).toBe(false);
}

it("streams bytes at the server offset, forwards Ctrl-C and resizes and closes only the attached shell", async () => {
  vi.useFakeTimers();
  const request = vi.spyOn(cloud, "request").mockResolvedValueOnce(frame)
    .mockResolvedValueOnce({ ...frame, output: "4pyT", offset: 99, truncated: true }).mockResolvedValue({ ok: true });
  await openShell();
  expect(request).toHaveBeenCalledWith("machineInspect", { ...scope, op: "open", cols: 80, rows: 24 });
  expect(document.body.textContent).toContain("$ ");
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...shell, op: "read", offset: 2 });
  expect(document.body.textContent).toContain("✓");
  expect(term.reset).toHaveBeenCalledOnce();
  await act(async () => term.input("\u0003"));
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...shell, op: "input", input: "\u0003" });
  term.resize({ cols: 99, rows: 21 });
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...shell, op: "resize", cols: 99, rows: 21 });
  request.mockResolvedValueOnce({ ...frame, output: "", offset: 99 });
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...shell, op: "read", offset: 99 });
  await click("Close shell");
  expect(document.body.textContent).not.toContain("✓");
  expect(term.dispose).toHaveBeenCalledOnce();
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...shell, op: "close" });
});

it("polls only while focused and visible, resuming once at the last offset", async () => {
  vi.useFakeTimers();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const request = vi.spyOn(cloud, "request").mockResolvedValueOnce(frame)
    .mockResolvedValueOnce({ ...frame, output: btoa("hello\r\n"), offset: 9 })
    .mockResolvedValue({ ...frame, output: "", offset: 9 });
  await openShell();
  focus.mockReturnValue(false);
  window.dispatchEvent(new Event("blur"));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(request).toHaveBeenCalledTimes(1);
  focus.mockReturnValue(true);
  window.dispatchEvent(new Event("focus"));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...shell, op: "read", offset: 2 });
  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(request).toHaveBeenCalledTimes(2);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...shell, op: "read", offset: 9 });
});

it("keeps the final bytes and read-only scrollback after exit until a new shell opens", async () => {
  vi.useFakeTimers();
  const request = vi.spyOn(cloud, "request").mockResolvedValueOnce(frame)
    .mockResolvedValueOnce({ ...frame, output: btoa("logout\r\n"), offset: 10, closed: true })
    .mockResolvedValueOnce({ ...frame, id: "next" });
  await openShell();
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(document.body.textContent).toContain("$ logout");
  expect(document.body.textContent).toContain("Shell closed.");
  expect(button("Close shell")).toBeUndefined();
  expect(term.dispose).not.toHaveBeenCalled();
  term.input("x");
  term.resize({ cols: 81, rows: 24 });
  window.dispatchEvent(new Event("focus"));
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(request).toHaveBeenCalledTimes(2);
  await openShell("Open shell");
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...scope, op: "open", cols: 80, rows: 24 });
  expect(document.body.textContent).not.toContain("logout");
  expect(term.dispose).toHaveBeenCalledOnce();
});

it("stops polling and clears the terminal on losing access; reconnect uses a new open", async () => {
  vi.useFakeTimers();
  const request = vi.spyOn(cloud, "request").mockResolvedValueOnce(frame)
    .mockRejectedValueOnce(new Error("Terminal expired")).mockResolvedValueOnce({ ...frame, id: "new" });
  await openShell();
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(request).toHaveBeenCalledTimes(2);
  expect(document.body.textContent).toContain("Terminal expired");
  expect(document.body.textContent).not.toContain("$ ");
  await openShell("Reconnect");
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...scope, op: "open", cols: 80, rows: 24 });
  await render({ ...scope, id: "other" });
  expect(document.body.textContent).not.toContain("$ ");
  expect(term.dispose).toHaveBeenCalledTimes(2);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(request).toHaveBeenCalledTimes(3);
});

it("keeps a single input in flight and drops unsent text when the view detaches", async () => {
  vi.useFakeTimers();
  let sent!: () => void;
  const pending = new Promise<void>(resolve => { sent = resolve; });
  const request = vi.spyOn(cloud, "request").mockResolvedValueOnce(frame).mockReturnValueOnce(pending)
    .mockResolvedValueOnce({ diff: "" });
  await openShell();
  term.input("a");
  term.input("b");
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...shell, op: "input", input: "a" });
  await click("Diff");
  await act(async () => { sent(); await vi.advanceTimersByTimeAsync(1000); });
  expect(term.dispose).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...scope, op: "diff" });
});

it("batches keystrokes behind the current write and preserves paste order across a Unicode boundary", async () => {
  vi.useFakeTimers();
  let sent!: () => void;
  const pending = new Promise<void>(resolve => { sent = resolve; });
  const request = vi.spyOn(cloud, "request").mockResolvedValueOnce(frame).mockReturnValueOnce(pending)
    .mockResolvedValue({ ok: true });
  await openShell();
  term.input("echo ");
  term.input("a");
  term.input("b");
  term.input("x".repeat(1021) + "🌍");
  term.input("\r");
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => sent());
  expect(request.mock.calls.slice(1)).toEqual(["echo ", "ab" + "x".repeat(1021), "🌍\r"].map(input =>
    ["machineInspect", { ...shell, op: "input", input }]));
});

it("sends the final terminal dimensions after an in-flight resize", async () => {
  vi.useFakeTimers();
  let resized!: () => void;
  const pending = new Promise<void>(resolve => { resized = resolve; });
  const request = vi.spyOn(cloud, "request").mockResolvedValueOnce(frame).mockReturnValueOnce(pending)
    .mockResolvedValue({ ok: true });
  await openShell();
  term.resize({ cols: 86, rows: 25 });
  term.resize({ cols: 89, rows: 26 });
  term.resize({ cols: 95, rows: 28 });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...shell, op: "resize", cols: 86, rows: 25 });
  await act(async () => resized());
  expect(request).toHaveBeenCalledTimes(3);
  expect(request).toHaveBeenLastCalledWith("machineInspect", { ...shell, op: "resize", cols: 95, rows: 28 });
});
