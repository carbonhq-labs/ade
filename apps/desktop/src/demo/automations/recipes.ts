import { blankBoardTrigger, boardCadence, duration, weekdays, type BoardTrigger, type Schedule, type Spec } from "@/components/automations/types";

import type { Source, Template } from "@/components/automations/templates";
export * from "@/components/automations/templates";
export type Trigger =
  | { source: "Schedule"; schedule: Schedule }
  | { source: "Board"; board: BoardTrigger }
  | { source: "Slack" | "Linear" | "Webhook"; target: string };

export type Recipe = Omit<Spec, "board" | "schedule"> & {
  description: string;
  reuse: boolean;
  assignee: string;
  triggers: Trigger[];
};
export type Entry = { id: string; spec: Recipe; enabled: boolean; creator: string };
export function trigger(source: Source, target?: string): Trigger {
  switch (source) {
    case "Schedule": return { source, schedule: { frequency: "weekly", weekday: 0, time: "09:00:00", timezone: "UTC", date: null } };
    case "Board": return { source, board: { ...blankBoardTrigger(), channel: "desktop" } };
    default: return { source, target: target ?? { Slack: "#support", Linear: "Desktop", Webhook: "incoming-event" }[source] };
  }
}

export function recipe(project: string, template?: Template): Recipe {
  if (template?.source === "Sentry") throw new Error("Sentry is coming soon");
  return {
    name: template?.name ?? "", description: template?.description ?? "", prompt: template?.prompt ?? "",
    harness: "claude_code", model: "opus", project, stance: "auto", effort: null,
    reuse: false, assignee: "Me", triggers: [trigger(template?.source ?? "Schedule", template?.target)],
  };
}

export function when(t: Trigger): string {
  if (t.source === "Board") return boardCadence(t.board);
  if (t.source === "Slack") return "New Slack messages in " + t.target;
  if (t.source === "Linear") return "Issues marked ready in " + t.target;
  if (t.source !== "Schedule") return "Webhook events on " + t.target;
  const { frequency, time, timezone, weekday, date, every } = t.schedule;
  const [hour, minute] = time.split(":");
  const clock = hour && minute ? (Number(hour) % 12 || 12) + ":" + minute + (Number(hour) < 12 ? " AM" : " PM") : "…";
  const prefix = {
    once: date || "Choose a date", daily: "Every day", weekdays: "Weekdays",
    weekly: weekdays[weekday ?? 0] + "s", interval: "Every " + duration(every ?? 60) + " starting",
  }[frequency];
  return prefix + " at " + clock + " " + timezone;
}

export function sample(t: Trigger, project: string) {
  switch (t.source) {
    case "Slack": return {
      event: `Slack · ${t.target}\nSam: The welcome screen is blank after I open a shared preview. Can you help?`,
      reply: "Draft reply to Sam\n\nCould you reopen the invitation in a private window and tell me whether the welcome screen loads? If it stays blank, please share your browser version and the time you opened the link.",
    };
    case "Linear": return {
      event: `Linear · ${t.target}\nADE-124 is ready for implementation. Show an empty state when a shared preview expires.`,
      reply: "Draft PR for ADE-124\n\n**Show an expired invitation message**\n\nReplace the blank preview with an expiry notice and a link to request a new invitation. Cover expired and valid links in the preview tests.",
    };
    case "Webhook": return {
      event: JSON.stringify({ event: t.target, project, status: "build_failed", branch: "main" }),
      reply: `The build failed on \`main\` in **${project}**. Hold the release until the build passes. The event has no run ID, so the next step is to find the failed job in the build history.`,
    };
    case "Board": return {
      event: `Board · ${t.board.channel}\nPlease check the desktop release notes before the next build.`,
      reply: "Suggested release note\n\nYou can now share a private preview with a teammate, allow comments, and revoke access.",
    };
    case "Schedule": return { event: when(t), reply: `Scheduled run for **${project}** · ${when(t)}` };
  }
}

export type View = "My automations" | "All automations" | "Scheduled";
export type Filters = { view: View; query: string; source?: Source; project?: string; status?: "Active" | "Paused" };

export function matches({ spec, enabled, creator }: Entry, filters: Filters) {
  if (filters.view === "My automations" && creator !== "Me") return false;
  if (filters.view === "Scheduled" && !spec.triggers.some(t => t.source === "Schedule")) return false;
  if (filters.source && !spec.triggers.some(t => t.source === filters.source)) return false;
  if (filters.project && spec.project !== filters.project) return false;
  if (filters.status && enabled !== (filters.status === "Active")) return false;
  return [spec.name, spec.description, spec.prompt, ...spec.triggers.map(when)].join(" ").toLowerCase().includes(filters.query.trim().toLowerCase());
}
