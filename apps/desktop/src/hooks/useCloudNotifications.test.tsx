// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dismissNotice, getNotices, pushNotice } from "@/hooks/useNotices";
import { isWindowFocused } from "@/lib/focus";
import { notifyOS } from "@/lib/notify";
import { openCloudUpdate } from "@/lib/openCloudUpdate";
import { playNotification } from "@/lib/sound";
import { defaults, setTaskPreferences } from "@/lib/taskPreferences";
import {
  cloudDialog, loadOverview, openCloudTask, request, selectWorkspace, signOut, type CloudUpdate,
} from "@/lib/workspaceCloud";
import { useCloudNotifications } from "./useCloudNotifications";

vi.hoisted(() => vi.stubEnv("VITE_CARBON_CLOUD_URL", "http://127.0.0.1:4719"));
vi.mock("@/lib/notify", () => ({ notifyOS: vi.fn() }));
vi.mock("@/lib/sound", () => ({ playNotification: vi.fn() }));
vi.mock("@/lib/focus", () => ({ isWindowFocused: vi.fn() }));

const update = (id: number, alert: CloudUpdate["alert"] = "completed", machine = "task"): CloudUpdate => ({
  id, machine, kind: "test", created: 123, actor: null, unread: true, alert,
  label: alert === "asking" ? "Agent needs permission" : alert === "failed" ? "Job failed" : "Agent finished",
});
const workspace = (id: string) => ({
  id, plan: "plus", projects: [{ id: "project" }],
  machines: ["task", "atom"].map(kind => ({ id: kind, kind, project: "project", name: "Private prompt", state: "stopped", unread: 1 })),
  feed: { cursor: 2, unread: 1, latest: [update(1)] },
});
let team: ReturnType<typeof workspace>;
let user: string;
let root: ReturnType<typeof createRoot>;
let take: ReturnType<typeof useCloudNotifications>;
const nav = { current: 0 };
const calls: [string, unknown][] = [];
const opened = vi.fn();
const dialog = vi.fn();
const refresh = () => act(async () => { await loadOverview(); });
function App({ visible }: { visible?: string }) {
  take = useCloudNotifications(nav, visible);
  return null;
}

beforeEach(async ({ onTestFinished }) => {
  team = workspace("team");
  user = "me";
  calls.length = 0;
  vi.mocked(isWindowFocused).mockReturnValue(true);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const data = JSON.parse(String(init.body));
    calls.push([path, data]);
    if (path === "/overview") return Response.json({
      taskActivity: true, user: { id: user }, plans: [], workspaces: [team, workspace("other")],
    });
    if (path === "/taskMarkRead") team.feed.latest = team.feed.latest.filter(item => !data.ids.includes(item.id));
    return Response.json({}, { headers: { "set-auth-token": "fixture" } });
  });
  onTestFinished(openCloudTask.subscribe(opened));
  onTestFinished(cloudDialog.subscribe(dialog));
  root = createRoot(document.createElement("div"));
  await request("api/auth/sign-in/email", {});
  await loadOverview();
  await act(() => root.render(<App />));
});

afterEach(async () => {
  await act(() => root.unmount());
  await signOut();
  for (const n of getNotices()) dismissNotice(n.sessionId);
  setTaskPreferences(defaults);
  localStorage.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("seeds silently, groups new unread events once and never rewinds or replays on remount", async () => {
  expect(getNotices()).toEqual([]);
  team.feed = { cursor: 6, unread: 4, latest: [update(6, "asking"), update(5, "failed"), update(2), update(1)] };
  await refresh();
  await refresh();
  team.feed.cursor = 2;
  await refresh();
  team.feed.cursor = 6;
  await refresh();
  expect(getNotices()).toEqual([{ sessionId: expect.stringMatching(/^cloud-update:/), kind: "asking", label: "Cloud · Agent needs permission and 1 more" }]);
  await act(() => root.render(null));
  await act(() => root.render(<App />));
  expect(getNotices()).toEqual([]);
  expect(playNotification).toHaveBeenCalledOnce();
  expect(notifyOS).not.toHaveBeenCalled();
});

it("consumes muted events and suppresses the visible task only in the foreground", async () => {
  await act(() => root.render(<App visible="task" />));
  team.feed = { cursor: 3, unread: 1, latest: [update(3)] };
  await refresh();
  await act(() => root.render(<App />));
  setTaskPreferences({ remote: false });
  team.feed = { cursor: 4, unread: 1, latest: [update(4, "asking")] };
  await refresh();
  setTaskPreferences({ remote: true, completed: false });
  team.feed = { cursor: 5, unread: 2, latest: [update(5, "failed"), update(4, "asking")] };
  await refresh();
  setTaskPreferences({ asking: false, completed: true });
  team.feed = { cursor: 6, unread: 1, latest: [update(6, "asking")] };
  await refresh();
  setTaskPreferences({ inApp: false });
  team.feed = { cursor: 7, unread: 1, latest: [update(7)] };
  await refresh();
  expect(getNotices()).toEqual([]);
  setTaskPreferences({ inApp: true, sound: false, local: false });
  team.feed = { cursor: 8, unread: 1, latest: [update(8, "failed")] };
  await refresh();
  expect(getNotices()).toMatchObject([{ kind: "completed", label: "Cloud · Job failed" }]);
  expect(playNotification).not.toHaveBeenCalled();
  expect(notifyOS).not.toHaveBeenCalled();
});

it("uses only generic desktop previews and opens the stopped Atom without resuming it", async () => {
  vi.mocked(isWindowFocused).mockReturnValue(false);
  await act(() => root.render(<App visible="task" />));
  setTaskPreferences({ desktop: false });
  team.feed = { cursor: 3, unread: 1, latest: [update(3)] };
  await refresh();
  setTaskPreferences({ desktop: true, preview: false });
  team.feed = { cursor: 4, unread: 1, latest: [update(4)] };
  await refresh();
  setTaskPreferences({ preview: true });
  team.feed = { cursor: 5, unread: 1, latest: [update(5, "asking", "atom")] };
  await refresh();
  expect(vi.mocked(notifyOS).mock.calls).toEqual([
    [expect.stringMatching(/^cloud-update:/), "completed", "Agent finished", ""],
    [expect.stringMatching(/^cloud-update:/), "asking", "Agent needs permission", "Cloud Atom"],
  ]);
  expect(getNotices()).toEqual([]);
  expect(playNotification).not.toHaveBeenCalled();
  calls.length = 0;
  await act(async () => { expect(take(vi.mocked(notifyOS).mock.calls[1][0])).toBe(true); });
  expect(dialog).toHaveBeenCalledExactlyOnceWith({ machine: "atom" });
  expect(calls).toEqual([["/overview", {}], ["/taskMarkRead", { workspace: "team", ids: [5] }], ["/overview", {}]]);
});

it("keeps a desktop banner clickable after a burst pushes its update past the preview", async () => {
  vi.mocked(isWindowFocused).mockReturnValue(false);
  team.feed = { cursor: 3, unread: 1, latest: [update(3)] };
  await refresh();
  const id = vi.mocked(notifyOS).mock.calls[0][0];
  team.feed = { cursor: 15, unread: 13, latest: Array.from({ length: 12 }, (_, i) => update(15 - i)) };
  await refresh();
  await act(async () => { take(id); });
  expect(opened).toHaveBeenCalledExactlyOnceWith("task");
  expect(calls.filter(([path]) => path === "/taskMarkRead")).toEqual([["/taskMarkRead", { workspace: "team", ids: [3] }]]);
});

it("opens only the chosen task and does not mark the rest of a burst read", async () => {
  team.feed = { cursor: 4, unread: 2, latest: [update(4), update(3)] };
  await refresh();
  const id = getNotices()[0].sessionId;
  await act(async () => { take(id); take(id); });
  expect(opened).toHaveBeenCalledExactlyOnceWith("task");
  expect(team.feed.latest).toEqual([update(3)]);
  expect(take("local-session")).toBe(false);
});

it("opens read activity without writing, but never after a newer navigation", async () => {
  calls.length = 0;
  await act(async () => { await openCloudUpdate("team", user, { ...update(1), unread: false }); });
  expect(calls).toEqual([["/overview", {}]]);
  expect(opened).toHaveBeenCalledExactlyOnceWith("task");
  team.feed = { cursor: 3, unread: 1, latest: [update(3)] };
  await refresh();
  await act(async () => {
    take(getNotices()[0].sessionId);
    nav.current++;
  });
  expect(opened).toHaveBeenCalledOnce();
  expect(team.feed.latest).toEqual([update(3)]);
});

it("ignores an OS click from before sign-out and seeds a new login silently", async () => {
  vi.mocked(isWindowFocused).mockReturnValue(false);
  team.feed = { cursor: 3, unread: 1, latest: [update(3)] };
  await refresh();
  expect(notifyOS).toHaveBeenCalledExactlyOnceWith(expect.any(String), "completed", "Agent finished", "Cloud task");
  const id = vi.mocked(notifyOS).mock.calls[0][0];
  await act(async () => { await signOut(); });
  user = "another";
  await act(async () => { await request("api/auth/sign-in/email", {}); await loadOverview(); });
  calls.length = 0;
  expect(take(id)).toBe(true);
  expect(calls).toEqual([]);
  expect(notifyOS).toHaveBeenCalledOnce();
  expect(opened).not.toHaveBeenCalled();
});

it("retires only Cloud notices across workspace and account changes and ignores stale clicks", async () => {
  pushNotice({ sessionId: "local", kind: "completed", label: "Done" });
  team.feed = { cursor: 3, unread: 1, latest: [update(3)] };
  await refresh();
  const id = getNotices()[1].sessionId;
  await act(() => selectWorkspace("other"));
  await act(() => selectWorkspace("team"));
  expect(getNotices()).toMatchObject([{ sessionId: "local" }]);
  expect(take(id)).toBe(true);
  team.feed = { cursor: 4, unread: 1, latest: [update(4)] };
  await refresh();
  const previous = getNotices()[1].sessionId;
  user = "someone-else";
  await refresh();
  expect(getNotices()).toMatchObject([{ sessionId: "local" }]);
  calls.length = 0;
  expect(take(previous)).toBe(true);
  expect(calls).toEqual([]);
  expect(opened).not.toHaveBeenCalled();
});

it("rechecks account, machine and project grants, including during navigation", async () => {
  await act(async () => {
    await openCloudUpdate("team", "other", update(1));
    await openCloudUpdate("other", user, update(1));
    const pending = openCloudUpdate("team", user, update(1));
    selectWorkspace("other");
    await pending;
    selectWorkspace("team");
    team.projects = [];
    await openCloudUpdate("team", user, update(1));
    team = workspace("team");
    await loadOverview();
    team.machines = [];
    await openCloudUpdate("team", user, update(1));
  });
  expect(calls.some(([path]) => path === "/taskMarkRead")).toBe(false);
  expect(opened).not.toHaveBeenCalled();
  expect(dialog).not.toHaveBeenCalled();
});
