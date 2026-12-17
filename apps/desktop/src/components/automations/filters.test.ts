import { expect, it } from "vitest";
import { filterAutomations } from "./filters";
import { blankBoardTrigger, type Automation } from "./types";
import type { Filters } from "./templates";

const projects = [{ path: "/repo", name: "Forge" }];
const weekly: Automation = {
  id: "weekly", enabled: true, nextRun: "2026-12-18T09:00:00Z",
  spec: {
    name: "Dependencies", project: "/repo", prompt: "Update packages", harness: "codex", model: "", stance: "manual",
    schedule: { frequency: "weekly", time: "09:00:00", timezone: "UTC", weekday: 4, date: null },
  },
};
const board = {
  ...weekly, id: "board", nextRun: null,
  spec: { ...weekly.spec, board: { ...blankBoardTrigger(), channel: "support" } },
};
const finished = {
  ...weekly, id: "finished", nextRun: null,
  spec: { ...weekly.spec, schedule: { ...weekly.spec.schedule, frequency: "once" as const, date: "2026-11-10" } },
};
const paused = { ...weekly, id: "paused", enabled: false };
const other = { ...weekly, id: "other", spec: { ...weekly.spec, project: "/other" } };

function visible(filters: Partial<Filters>, scoped = true) {
  return filterAutomations([weekly, board, finished, paused, other], {
    view: "All automations", query: "", ...filters,
  }, projects, scoped).map(a => a.id);
}

it("distinguishes listening Board triggers from completed one-off schedules", () => {
  expect(visible({ status: "Active" })).toEqual(["weekly", "board"]);
  expect(visible({ status: "Finished" })).toEqual(["finished"]);
  expect(visible({ status: "Paused" })).toEqual(["paused"]);
});

it("searches the active trigger and respects the current project scope", () => {
  expect(visible({ query: " FRIDAYS ", status: "Active" })).toEqual(["weekly"]);
  expect(visible({ query: "support", view: "Scheduled" })).toEqual([]);
  expect(visible({ query: "forge", view: "Board" })).toEqual(["board"]);
  expect(visible({ query: "packages", source: "Schedule", project: "/other" })).toEqual([]);
  expect(visible({ project: "/other" }, false)).toEqual(["other"]);
});
