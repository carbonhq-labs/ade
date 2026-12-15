// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { openCloudUpdate } from "@/lib/openCloudUpdate";
import * as cloud from "@/lib/workspaceCloud";
import { CloudActivity } from "./CloudActivity";

vi.mock("@/lib/openCloudUpdate", () => ({ openCloudUpdate: vi.fn() }));

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const machine = { id: "vm", project: "repo", kind: "task", creator: "owner", state: "stopped", name: "Build", unread: 2 } as cloud.Machine;
const atom = { ...machine, id: "bot", project: null, kind: "atom", name: "Review", unread: 1 } as cloud.Machine;
const text = () => document.querySelector('[role="dialog"]')?.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent) === label);
async function click(label: string) {
  expect(button(label), label).toBeDefined();
  await act(async () => button(label)!.click());
}
async function signal(event: string) {
  await act(async () => { window.dispatchEvent(new Event(event)); });
}

function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const w = {
    id: "team", name: "Studio", plan: "pro", machines: [machine, atom], projects: [{ id: "repo" }],
    feed: { unread: 3, latest: [], cursor: 6 }, members: [{ id: "owner", name: "Taylor" }],
  } as unknown as cloud.Workspace;
  const overview = { taskActivity: true, user: { id: "me" }, workspaces: [w] } as cloud.Overview;
  const latest = { id: 6, machine: "bot", kind: "agent", created: 1800000000, actor: null, label: "Agent finished", alert: "completed", unread: true } as cloud.CloudUpdate;
  const items: cloud.CloudUpdate[] = [
    latest,
    { ...latest, id: 5, machine: "vm", label: "Job failed", alert: "failed", actor: "owner", unread: false },
    { ...latest, id: 4, machine: "vm", label: "Agent needs permission", alert: "asking" },
    { ...latest, id: 3, machine: "vm", label: "Crew needs a decision", alert: "asking" },
    { ...latest, id: 2, machine: "vm", label: "Machine resumed", alert: null, actor: "me", unread: false },
  ];
  let following = false;
  const requests = vi.spyOn(cloud, "request").mockImplementation(async (action, data) => {
    const input = data as { machine?: string; before?: number; unreadOnly?: boolean; ids: number[]; following: boolean };
    if (action === "taskMarkRead") {
      for (const item of items) if (input.ids.includes(item.id)) item.unread = false;
      return {};
    }
    if (action === "taskFollow") {
      following = input.following;
      return { following };
    }
    if (action !== "taskFeed") throw new Error("Unexpected operation");
    const scoped = items.filter(i => input.machine ? i.machine === input.machine : i.alert);
    const rows = scoped.filter(i => (!input.before || i.id < input.before) && (!input.unreadOnly || i.unread));
    return structuredClone({ items: rows.slice(0, 2), unread: scoped.filter(i => i.unread).length,
      before: rows.length > 2 ? rows[1].id : null, following: input.machine ? following : undefined });
  });
  const load = vi.spyOn(cloud, "loadOverview").mockResolvedValue(overview);
  async function render(m?: cloud.Machine, compact = false) {
    await act(async () => root.render(<TooltipProvider><CloudActivity overview={overview} w={w} m={m} compact={compact} /></TooltipProvider>));
  }
  return { overview, w, requests, load, render, items, calls: (action: string) => requests.mock.calls.filter(([name]) => name === action).map(([, data]) => data) };
}

it("gates both triggers and drops an open timeline when the machine or project grant goes away", async () => {
  const { overview, w, requests, render } = fixture();
  overview.taskActivity = false;
  await render();
  expect(button("Inbox, 3 unread")).toBeUndefined();
  overview.taskActivity = true;
  w.plan = null;
  await render(machine);
  expect(button("Activity, 2 unread")).toBeUndefined();
  w.plan = "pro";
  overview.workspaces = [{ ...w, machines: [] }];
  await render(machine);
  expect(button("Activity, 2 unread")).toBeUndefined();
  expect(requests).not.toHaveBeenCalled();
  overview.workspaces = [w];
  await render(machine);
  await click("Activity, 2 unread");
  expect(text()).toContain("Job failed");
  overview.workspaces = [{ ...w, projects: [] }];
  await render(machine);
  expect(text()).toBe("");
  expect(button("Activity, 2 unread")).toBeUndefined();
});

it("opens an Atom from the personal inbox without marking other rows or resuming anything", async () => {
  const { render, items, calls, requests } = fixture();
  await render(undefined, true);
  await click("Cloud Inbox, 3 unread");
  expect(calls("taskFeed")).toEqual([{ workspace: "team", unreadOnly: false }]);
  expect(text()).toMatch(/Agent finished.*Atom · Review · System.*Job failed.*Task vm · Taylor/);
  expect(text()).not.toContain(machine.name);
  expect(document.querySelector("time")?.dateTime).toBe(new Date(items[0].created * 1000).toISOString());
  expect(text()).not.toContain("Machine resumed");
  expect(calls("taskMarkRead")).toEqual([]);
  await act(async () => document.querySelector<HTMLButtonElement>('[role="dialog"] button:has(time)')!.click());
  expect(openCloudUpdate).toHaveBeenCalledWith("team", "me", items[0]);
  expect(requests.mock.calls.every(([name]) => name === "taskFeed")).toBe(true);
  expect(text()).toBe("");
});

it("marks loaded unread IDs only, excluding later arrivals and older pages", async () => {
  const { items, calls, load, render } = fixture();
  await render();
  await click("Inbox, 3 unread");
  await click("Unread");
  expect(calls("taskFeed").at(-1)).toEqual({ workspace: "team", unreadOnly: true });
  expect(text()).not.toContain("Job failed");
  expect(text()).not.toContain("Crew needs a decision");
  items.unshift({ ...items[0], id: 7, label: "New update" });
  await click("Mark 2 as read");
  expect(calls("taskMarkRead")).toEqual([{ workspace: "team", ids: [6, 4] }]);
  expect(load).toHaveBeenCalledOnce();
  expect(text()).toMatch(/New update.*Crew needs a decision/);
  expect(text()).not.toContain("Agent finished");
  await click("Mark 2 as read");
  expect(text()).toContain("No unread updates");
});

it("splits explicit reads at the endpoint limit and excludes rows without a project grant", async () => {
  const { items, requests, calls, render, w } = fixture();
  const alerts = Array.from({ length: 101 }, (_, i) => ({ ...items[0], id: 200 - i }));
  requests.mockResolvedValueOnce({ items: [...alerts, items[2]], before: null, unread: 102 });
  w.projects = [];
  await render();
  await click("Inbox, 3 unread");
  await click("Mark 101 as read");
  expect(calls("taskMarkRead")).toEqual([
    { workspace: "team", ids: alerts.slice(0, 100).map(item => item.id) },
    { workspace: "team", ids: [100] },
  ]);
});

it("shows non-notifying events and lets a viewer follow or mute without reading or waking a stopped machine", async () => {
  const { calls, render, requests } = fixture();
  await render(machine);
  await click("Activity, 2 unread");
  await click("Load older updates");
  expect(calls("taskFeed").at(-1)).toEqual({ workspace: "team", machine: "vm", before: 4, unreadOnly: false });
  expect(text()).toMatch(/Job failed.*Taylor.*Machine resumed.*You/);
  expect(text()).not.toContain("Review");
  await click("Follow");
  await click("Mute");
  expect(calls("taskFollow")).toEqual([true, false].map(following => ({ workspace: "team", machine: "vm", following })));
  expect(requests.mock.calls.every(([name]) => name === "taskFeed" || name === "taskFollow")).toBe(true);
  expect(text()).toContain("Machine resumed");
});

it("rechecks older pages on polling, keeps rows pushed down by arrivals and drops revoked ones", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const { render, items, w } = fixture();
  await render();
  await click("Inbox, 3 unread");
  await click("Load older updates");
  items.unshift({ ...items[0], id: 7, label: "New update" });
  await act(async () => vi.advanceTimersByTimeAsync(15000));
  expect(text()).toMatch(/New update.*Agent finished.*Job failed.*Crew needs a decision/);
  items.splice(3, 1);
  await act(async () => vi.advanceTimersByTimeAsync(15000));
  expect(text()).not.toContain("Agent needs permission");
  w.projects = [];
  await render();
  expect(text()).not.toContain("Task vm");
  expect(text()).toContain("Review");
  w.plan = null;
  await render();
  expect(text()).toBe("");
});

it("ignores a delayed older page after a filter change and hides rows until access is checked again", async () => {
  const { requests, render, items } = fixture();
  await render();
  await click("Inbox, 3 unread");
  let finish!: (value: object) => void;
  requests.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await click("Load older updates");
  await click("Unread");
  await act(async () => finish({ items: [items[3]], before: null, unread: 3 }));
  expect(text()).not.toContain("Crew needs a decision");
  expect(text()).toContain("Agent needs permission");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(text()).not.toContain("Agent needs permission");
  hidden.mockReturnValue(false);
  items.splice(2);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
  expect(text()).not.toContain("Agent needs permission");
  expect(text()).toContain("Agent finished");
});

it("hides data on disconnect or failure, retries on reconnect and rejects late account responses", async () => {
  const { render, requests, overview } = fixture();
  await render();
  await click("Inbox, 3 unread");
  await signal("offline");
  expect(text()).toContain("Reconnect");
  expect(text()).not.toContain("Agent finished");
  await signal("online");
  expect(text()).toContain("Agent finished");
  requests.mockRejectedValueOnce(new Error("Sensitive failure detail"));
  await signal("focus");
  expect(text()).not.toContain("Sensitive failure detail");
  expect(text()).not.toContain("Agent finished");
  let finish!: (value: object) => void;
  requests.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await click("Retry");
  overview.user.id = "other";
  await render();
  await act(async () => finish({ items: [{ id: 7, machine: "bot", label: "Private update" }], before: null, unread: 0 }));
  expect(text()).toBe("");
});
