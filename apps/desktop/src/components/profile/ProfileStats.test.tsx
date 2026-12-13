// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import HomeCards from "@/components/home/HomeCards";
import { useProfileUsage } from "@/hooks/useProfileUsage";
import { invoke } from "@/lib/transport";
import type { ProfileUsage } from "@/types/ProfileUsage";
import ProfileStats from "./ProfileStats";

const remote = { id: "remote", name: "Studio", status: "connected" };
let servers = [remote];
vi.mock("@/lib/servers", () => ({ useServers: () => servers, useLocalServer: () => null }));
vi.mock("@/lib/transport", () => ({ LOCAL: "local", invoke: vi.fn() }));
vi.mock("@/hooks/useSubscriptionUsage", () => ({
  useSubscriptionUsage: () => ({ rows: [], now: Date.now(), loading: false, error: false }),
}));

const date = (day: number) => `2026-11-${day}T12:00:00Z`;
const hour = (day: number) => Date.parse(date(day)) / 3_600_000;
const local: ProfileUsage = {
  lifetimeTokens: 110, undatedTokens: 10, longestTurnMs: null,
  dailyTokens: [["2026-11-10", 40], ["2026-11-12", 60]],
  hourlyTokens: [[hour(10), 40], [hour(12), 60]], sessionStarts: [date(10)], readsAgentRecords: true,
};
const studio: ProfileUsage = {
  lifetimeTokens: 135, undatedTokens: 5, longestTurnMs: 125_000,
  dailyTokens: [["2026-11-11", 80], ["2026-11-12", 50]],
  hourlyTokens: [[hour(11), 80], [hour(12), 50]], sessionStarts: [date(10), date(11)], readsAgentRecords: true,
};

function Profile() {
  const stats = useProfileUsage();
  return <>
    <ProfileStats {...stats} />
    <HomeCards sessions={[]} statusBySession={{}} prFor={() => undefined} onOpenSession={() => {}}
      inScope={() => false} heatmap={stats.heatmap} />
  </>;
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
const render = () => act(async () => root.render(<Profile />));
const metrics = () => [...host.querySelector("dl")!.querySelectorAll("dd")].map(node => node.textContent);
const heatmap = () => host.querySelector('[role="img"]')?.getAttribute("aria-label");

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.setSystemTime(new Date(date(12)));
  servers = [remote];
  host = document.createElement("div");
  root = createRoot(host);
  vi.mocked(invoke).mockImplementation(async (_, __, id) => id === "local" ? local : studio);
});

afterEach(() => {
  act(() => root.unmount());
  localStorage.clear();
  vi.resetAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("combines overlapping UTC days before measuring the peak and streaks, across all projects", async () => {
  await render();
  expect(metrics()).toEqual(["245", "110", "2m", "3d", "3d"]);
  expect(host.textContent).toContain("15 lifetime tokens have no activity date");
  expect(heatmap()).toBe("3 sessions · 2 active days · 230 tokens in the last 26 weeks");
  expect(vi.mocked(invoke).mock.calls).toEqual([["profile_usage", {}, "local"], ["profile_usage", {}, "remote"]]);
});

it("says which machines leave out Claude Code and Codex runs outside Carbon", async () => {
  await render();
  expect(host.textContent).not.toContain("aren’t counted");

  await act(async () => root.render(null));
  localStorage.clear();
  vi.mocked(invoke).mockImplementation(async (_, __, id) => ({ ...(id === "local" ? local : studio), readsAgentRecords: id !== "local" }));
  await render();
  expect(host.textContent).toContain("Claude Code and Codex runs outside Carbon on This Mac aren’t counted.");

  await act(async () => root.render(null));
  vi.mocked(invoke).mockImplementation(async (_, __, id) => ({ ...(id === "local" ? local : studio), readsAgentRecords: false }));
  await render();
  expect(host.textContent).toContain("Claude Code and Codex runs outside Carbon aren’t counted.");
});

it("keeps an offline machine through a remount, replaces its saved totals on reconnect and drops it on removal", async () => {
  await render();
  await act(async () => root.render(null));
  servers = [{ ...remote, status: "disconnected" }];
  vi.mocked(invoke).mockClear();
  await render();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(metrics()[0]).toBe("245");
  expect(host.textContent).toContain("Studio (stale)");
  expect(heatmap()).toContain("3 sessions · 2 active days · 230 tokens");

  servers = [remote];
  vi.mocked(invoke).mockResolvedValueOnce({ ...local, longestTurnMs: 30_000 });
  await render();
  expect(metrics()).toEqual(["220", "120", "30s", "1d", "1d"]);
  expect(host.textContent).not.toContain("stale");
  expect(heatmap()).toContain("2 sessions · 1 active day · 200 tokens");

  servers = [];
  await render();
  expect(metrics()).toEqual(["110", "60", "—", "1d", "1d"]);
  expect(heatmap()).toContain("1 session · 1 active day · 100 tokens");
});

it("shows partial results and retries only a failed machine", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error("timeout"));
  await render();
  expect(metrics()[0]).toBe("135");
  expect(host.textContent).toContain("This Mac (unavailable)");
  const retry = [...host.querySelectorAll("button")].find(node => node.textContent === "Retry")!;
  await act(async () => retry.click());
  expect(metrics()[0]).toBe("245");
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(host.textContent).not.toContain("This Mac (unavailable)");
});

it("ignores an earlier connection's delayed reply", async () => {
  let finish!: (usage: ProfileUsage) => void;
  vi.mocked(invoke).mockResolvedValueOnce(local).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await render();
  servers = [{ ...remote, status: "disconnected" }];
  await render();
  expect(host.textContent).toContain("Studio (unavailable)");
  servers = [remote];
  await render();
  await act(async () => finish(local));
  expect(metrics()[0]).toBe("245");
});

it("includes an older server's active and settled sessions once and uses its hourly ledger", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd, args, id) => {
    if (id === "local") return local;
    if (cmd === "profile_usage") return { ...studio, hourlyTokens: undefined, sessionStarts: undefined };
    if (cmd === "token_activity") return { byCwd: [{ cwd: "/other", hours: studio.hourlyTokens }] };
    const first = { sessionId: "a", projectPath: "/other", created: date(10) };
    return args?.archived ? [first, { ...first, sessionId: "b", created: date(11) }] : [first];
  });
  await render();
  expect(metrics()[0]).toBe("245");
  expect(heatmap()).toContain("3 sessions · 2 active days · 230 tokens");
});

it("does not present missing records as zero activity", async () => {
  servers = [{ ...remote, status: "disconnected" }];
  vi.mocked(invoke).mockRejectedValueOnce(new Error("unknown command"));
  await render();
  expect(host.textContent).toContain("This Mac (unavailable, update required)");
  expect(host.textContent).toContain("Studio (unavailable)");
  expect(host.textContent).toContain("Activity unavailable");
  expect(host.textContent).not.toContain("0 active days");
  expect(host.textContent).not.toContain("Lifetime tokens");
});

it("keeps a saved reading when refreshing it fails", async () => {
  await render();
  await act(async () => root.render(null));
  vi.mocked(invoke).mockResolvedValueOnce(local).mockRejectedValueOnce(new Error("timeout"));
  await render();
  expect(metrics()[0]).toBe("245");
  expect(host.textContent).toContain("Studio (stale)");
  expect(heatmap()).toContain("230 tokens");
});
