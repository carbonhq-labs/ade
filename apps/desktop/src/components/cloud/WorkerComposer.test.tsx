// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import * as cloud from "@/lib/workspaceCloud";
import { CloudTaskChat } from "./CloudTaskChat";
import { WorkerComposer } from "./WorkerComposer";

it("recovers an interrupted creation without resending, then queues and steers on the same task", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    host.remove();
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const m = { id: "task", creator: "sam", project: "project", name: "Check setup", kind: "task", state: "running",
    size: "small", audience: "private" } as cloud.Machine;
  const w = { id: "team", plan: "plus", projects: [{ id: "project", setupVersion: 2 }], machines: [m] } as cloud.Workspace;
  const overview = { sandbox: {}, privateTasks: true, local: true, compute: false, user: { id: "sam" }, workspaces: [w],
    versions: { anthropic: "version" }, sizes: [{ id: "small", weight: 1, cpu: 1, ram: 4, plan: "plus" }] } as cloud.Overview;
  const opened = vi.spyOn(cloud.openCloudTask, "emit");
  vi.spyOn(cloud, "loadOverview").mockResolvedValue(overview);
  let action = "create", requestId = "", offline = true;
  const request = vi.spyOn(cloud, "request").mockImplementation(async (path, body) => {
    if (path === "desktop/read") return { tasks: [], messages: [{ role: "assistant", text: "Ready" }], working: true };
    if (path === "desktop/receipt") {
      if (offline) throw new Error("Offline");
      return { requestId, action, state: "succeeded", taskId: m.id };
    }
    requestId = (body as { requestId: string }).requestId;
    if (offline) throw new Error("Lost response");
    return { requestId, state: "queued" };
  });
  async function send(text: string, label: string) {
    const input = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const button = [...host.querySelectorAll("button")].find(b => b.textContent === label);
    await act(async () => button!.click());
  }
  const form = <WorkerComposer overview={overview} workspace={w.id} />;
  await act(async () => root.render(form));
  await send("Check setup", "Start task");
  expect(host.textContent).toContain("Check receipt");
  expect(localStorage.length).toBe(1);
  expect(localStorage.getItem(localStorage.key(0)!)).not.toContain("Check setup");
  const first = requestId;
  expect(first).toMatch(/^[a-f0-9-]{36}$/);
  expect(request).toHaveBeenCalledWith("desktop/create", expect.objectContaining({
    requestId: first, workspace: w.id, project: "project", size: "small", prompt: "Check setup",
    consent: { model: "version", github: null, weight: 1, setup: 2, copy: null, branch: "" },
  }));
  await act(async () => root.render(null));
  offline = false;
  await act(async () => root.render(form));
  expect(request).toHaveBeenLastCalledWith("desktop/receipt", { workspace: w.id, project: "project", requestId: first });
  expect(opened).toHaveBeenCalledExactlyOnceWith(m.id);
  expect(localStorage.length).toBe(0);
  action = "reply";
  await act(async () => root.render(<CloudTaskChat m={m} w={w} overview={overview} close={vi.fn()} />));
  expect(host.textContent).toContain("Ready");
  expect(host.textContent).not.toContain("Stop machine");
  await send("Later", "Queue");
  const queued = requestId;
  await send("Now", "Steer");
  expect(new Set([first, queued, requestId]).size).toBe(3);
  expect(request).toHaveBeenCalledWith("desktop/reply", expect.objectContaining({ id: m.id, delivery: "queue", prompt: "Later" }));
  expect(request).toHaveBeenCalledWith("desktop/reply", expect.objectContaining({ id: m.id, delivery: "steer", prompt: "Now" }));
  expect(request.mock.calls.filter(([path]) => path === "desktop/create")).toHaveLength(1);
  expect(request.mock.calls.every(([path]) => path.startsWith("desktop/"))).toBe(true);
});
