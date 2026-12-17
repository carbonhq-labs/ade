import type { ApprovalPolicy, Effort, Harness } from "@/types/events";

export type Schedule = {
  frequency: "once" | "daily" | "weekdays" | "weekly" | "interval";
  time: string;
  timezone: string;
  date: string | null;
  weekday: number | null;
  /** Minutes between runs, for `interval`. */
  every?: number | null;
};

export type Spec = {
  name: string;
  prompt: string;
  project: string;
  harness: Harness;
  model: string;
  schedule: Schedule;
  stance: ApprovalPolicy;
  /** `null` runs at the agent's default. */
  effort?: Effort | null;
  /** Present when Board messages start the runs; the schedule is then parked. */
  board?: BoardTrigger | null;
};

export type BoardTrigger = {
  channel: string;
  /** `worker` claims ready tasks by label instead of following messages. */
  mode: "events" | "worker";
  messages: "any" | "threads" | "replies";
  /** `key=value` each. */
  labels: string[];
  schema: string | null;
  /** `me`, or a handle. */
  mention: string | null;
  reply: boolean;
};

export const BOARD_MESSAGE_OPTIONS: ReadonlyArray<{ value: BoardTrigger["messages"]; label: string }> = [
  { value: "any", label: "New threads and replies" },
  { value: "threads", label: "New threads only" },
  { value: "replies", label: "Replies only" },
];

export type BoardState = {
  cursor: string | null;
  queue: { message: { id: string; text: string }; link: string; at: string }[];
  overflow: number;
  overflowAt: string | null;
};

/** The listener's state on the server, for this page alone. */
export type BoardLive = {
  state: "starting" | "following" | "waiting" | "working" | "error" | "disconnected";
  detail?: string | null;
};

export type Automation = {
  id: string;
  spec: Spec;
  enabled: boolean;
  nextRun: string | null;
  board?: BoardState | null;
  live?: BoardLive | null;
  /** The Board channel whose archiving paused it, until it is resumed or edited. */
  pausedFor?: { channel: string; at: string } | null;
};

export type RunBoard = {
  channel: string;
  messageId: string;
  thread: string;
  author: string;
  link: string;
  task: boolean;
  settled: boolean;
  replyId: string | null;
  note: string | null;
  /** Stopped, its task held on Board until Retry. */
  held?: boolean;
};
export type Run = {
  id: string;
  automationId: string;
  sessionId: string | null;
  scheduledFor: string | null;
  at: string;
  status: "running" | "needs_approval" | "succeeded" | "failed" | "skipped" | "interrupted";
  detail: string | null;
  board?: RunBoard | null;
};
export type Inventory = { automations: Automation[]; runs: Run[] };

/** What "Automate this session" opens the editor with. */
export type Prefill = { spec: Partial<Spec>; sessionId: string };

/** `draft_automation`'s answer: the drafted prompt, or why not and the first prompt instead. */
export type Draft = { prompt: string | null; firstPrompt: string; error: string | null };

export const frequencies = {
  once: "Once",
  interval: "Repeating",
  daily: "Daily",
  weekdays: "Weekdays",
  weekly: "Weekly",
};

/// Labels match the composer's picker; `dontAsk` stays out there too.
export const stances: { id: ApprovalPolicy; label: string }[] = [
  { id: "manual", label: "Ask every time" },
  { id: "auto", label: "Auto" },
  { id: "plan", label: "Plan" },
  { id: "bypassPermissions", label: "Bypass permissions" },
];

export const QUEUE_CAP = 5;

export const blankBoardTrigger = (): BoardTrigger => ({
  channel: "",
  mode: "events",
  messages: "any",
  labels: [],
  schema: null,
  mention: null,
  reply: false,
});

/** One line saying what starts the runs. */
/** The note on an automation or routine Board paused by archiving its channel. */
export function pausedNote(channel: string) {
  return `Paused when Board archived ${channel}`;
}

export function boardCadence(trigger: BoardTrigger) {
  const labels = trigger.labels.length ? ` labelled ${trigger.labels.join(", ")}` : "";
  if (trigger.mode === "worker") return `Tasks in ${trigger.channel}${labels}`;
  const kind = { any: "Messages", threads: "New threads", replies: "Replies" }[trigger.messages];
  const mention = trigger.mention ? ` mentioning ${trigger.mention === "me" ? "you" : "@" + trigger.mention}` : "";
  const schema = trigger.schema ? ` with ${trigger.schema} data` : "";
  return `${kind} in ${trigger.channel}${labels}${schema}${mention}`;
}

export const MIN_INTERVAL = 5;
export const MAX_INTERVAL = 12 * 60;

export function duration(minutes: number) {
  return minutes % 60 ? `${minutes} min` : `${minutes / 60}h`;
}

export function cadence(schedule: Schedule) {
  if (schedule.frequency === "interval")
    return `Every ${duration(schedule.every ?? 60)} from ${schedule.time.slice(0, 5)}`;
  return frequencies[schedule.frequency];
}
export const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function stamp(instant: string, timeZone: string) {
  const date = new Date(instant);
  try {
    return date.toLocaleString(undefined, { timeZone, dateStyle: "medium", timeStyle: "short" });
  } catch {
    // The server can have newer IANA zone data than the webview.
    return date.toISOString();
  }
}

export function scheduleSummary(schedule: Schedule) {
  const { frequency, time, timezone, weekday, date, every } = schedule;
  const [hour, minute] = time.split(":");
  const clock = hour && minute ? (Number(hour) % 12 || 12) + ":" + minute + (Number(hour) < 12 ? " AM" : " PM") : "…";
  const prefix = {
    once: date || "Choose a date", daily: "Every day", weekdays: "Weekdays",
    weekly: weekdays[weekday ?? 0] + "s", interval: "Every " + duration(every ?? 60) + " starting",
  }[frequency];
  return prefix + " at " + clock + " " + timezone;
}
