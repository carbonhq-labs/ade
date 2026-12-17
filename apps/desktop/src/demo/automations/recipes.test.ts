import { expect, it } from "vitest";
import { matches, recipe, sample, templates, trigger, when, type Entry } from "./recipes";

it("opens the weekly template with an editable Monday morning schedule", () => {
  const draft = recipe("ade", templates.find(t => t.source === "Schedule"));
  const [first] = draft.triggers;
  expect(when(first)).toBe("Mondays at 9:00 AM UTC");
  if (first.source !== "Schedule") throw new Error("Expected a schedule");
  first.schedule.weekday = 2;
  first.schedule.time = "00:15:00";
  expect(when(first)).toBe("Wednesdays at 12:15 AM UTC");
  first.schedule.time = "12:15:00";
  expect(when(first)).toBe("Wednesdays at 12:15 PM UTC");
  expect(when(trigger("Schedule"))).toBe("Mondays at 9:00 AM UTC");
});

it("keeps Sentry out of runnable recipes", () => {
  expect(() => recipe("ade", templates.find(t => t.source === "Sentry"))).toThrow(/coming soon/);
});

it.each(["Slack", "Linear", "Webhook"] as const)("uses the configured %s target in local runs", source => {
  const t = trigger(source, "test-target");
  expect(when(t)).toContain("test-target");
  const { event, reply } = sample(t, "ade");
  expect(event).toContain("test-target");
  expect(reply).toBeTruthy();
  if (source === "Webhook") expect(JSON.parse(event).project).toBe("ade");
});

it("combines scope, search, project and status across all triggers", () => {
  const entry: Entry = { id: "1", enabled: false, creator: "Sam", spec: {
    ...recipe("ade"), triggers: [trigger("Slack", "#triage"), trigger("Schedule")],
  } };
  const filters = { view: "Scheduled", query: " TRIAGE ", source: "Schedule", project: "ade", status: "Paused" } as const;
  expect(matches(entry, filters)).toBe(true);
  expect(matches(entry, { ...filters, project: "forge" })).toBe(false);
  expect(matches(entry, { ...filters, status: "Active" })).toBe(false);
  expect(matches(entry, { ...filters, view: "My automations" })).toBe(false);
  expect(matches(entry, { ...filters, view: "All automations" })).toBe(true);
  expect(matches(entry, { ...filters, source: "Webhook" })).toBe(false);
});
