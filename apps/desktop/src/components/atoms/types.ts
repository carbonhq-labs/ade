import { parseAtomReply } from "@/lib/atomReply";
import type { MessageReaction } from "@/lib/messageReactions";
import type { BoardTrigger, Schedule } from "@/components/automations/types";
import type { AgentEvent, Harness, SessionIndexItem, SessionStatus } from "@/types/events";

/// Hand-written to match `atoms.rs`, like the automation types beside it.
export type RoutineSpec = {
  name: string;
  prompt: string;
  schedule: Schedule;
  /** A shell command; the Atom wakes only when its output changes. */
  check: string | null;
  /** Runs on Board messages instead of the schedule, which is kept and never fires. */
  board?: BoardTrigger | null;
};

export type RoutineRun = {
  at: string;
  outcome: "sent" | "baseline" | "unchanged" | "failed";
  detail: string | null;
};

export type Routine = RoutineSpec & {
  id: string;
  enabled: boolean;
  nextRun: string | null;
  last: RoutineRun | null;
  /** The Board channel whose archiving paused it, until it is resumed or edited. */
  pausedFor?: ChannelPause | null;
};

/** Why an automation or routine stopped: its Board channel was archived. */
export type ChannelPause = { channel: string; at: string };

export type Atom = {
  id: string;
  name: string;
  role: string;
  look: string;
  harness: Harness;
  sessionId: string;
  folder: string;
  template: string | null;
  created: string;
  routines: Routine[];
  /** In the favorites grid. Both the grid and the list follow `atoms`' order. */
  favorite: boolean;
  board?: AtomBoard;
  reactions?: Record<string, MessageReaction[]>;
};

export type BoardFollowMode = "mentions" | "thread" | "all";

/// `atoms::board::view`: the Atom's side of Carbon Board.
export type AtomBoard = {
  enabled: boolean;
  /** Null until the channel is made, and while Board is off. */
  channel: string | null;
  /** Who besides the user reads the channel. Null when the board couldn't say. */
  others?: string[] | null;
  follows: string[];
  followModes?: Partial<Record<string, BoardFollowMode>>;
  /** Follows Board dropped when it archived their channel, each offering Follow again. */
  unfollowed?: { channel: string; mode: BoardFollowMode; at: string }[];
  /** What it posts as. */
  profile: string;
  /** How to mention it: `@<user>/<profile>`. */
  mention: string | null;
  live: { state: "off" | "following" | "paused" | "error"; detail: string | null };
};

/** What the panel says about who can read an Atom's channel, from the board's answer now. */
export type ChannelAccess = { state: "private" } | { state: "shared"; others: string[] } | { state: "unknown" };

export function channelAccess(board: Pick<AtomBoard, "others">): ChannelAccess {
  if (!board.others) return { state: "unknown" };
  return board.others.length === 0 ? { state: "private" } : { state: "shared", others: board.others };
}

export type AtomInventory = { root: string; sharedFolder?: string; atoms: Atom[]; board?: boolean };

export type MemoryFile = { path: string; text: string | null; modified: string | null };

/// An Atom's folder on any server: `<home>/atoms/<v7 id>`. Read off the shape
/// because every server runs Atoms and `root` names only This Mac's home.
const ATOM_FOLDER = /\/atoms\/[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/// True for a session that is an Atom's own chat, current or reset, on this
/// server or another. Those live in the Atoms page and never in the Tasks sidebar.
export function isAtomSession(item: Pick<SessionIndexItem, "projectPath">, root: string | null): boolean {
  return (!!root && item.projectPath.startsWith(root + "/")) || ATOM_FOLDER.test(item.projectPath);
}

/// What a session an Atom started looks like from the Atom's side.
export type AtomTask = {
  item: SessionIndexItem;
  waiting: boolean;
  running: boolean;
  pr: "open" | "draft" | "merged" | null;
};

export type AtomPresence = "idle" | "thinking" | "working" | "waiting" | "blocked" | "done";

/** A question on either chat takes priority over work the Atom can do on its own. */
export function atomPresence(
  status: SessionStatus,
  thinking: boolean,
  asking: boolean,
  tasks: ReadonlyArray<Pick<AtomTask, "waiting" | "running">>,
): AtomPresence {
  if (asking || tasks.some((task) => task.waiting)) return "blocked";
  if (status === "in_progress") return thinking ? "thinking" : "working";
  if (tasks.some((task) => task.running)) return "waiting";
  return status === "completed" ? "done" : "idle";
}

/** Surface attention and active work ahead of a completed turn on the shared rail. */
export function rosterPresence(states: readonly AtomPresence[]): AtomPresence {
  const priority = ["blocked", "working", "thinking", "waiting", "done"] as const;
  return priority.find(state => states.includes(state)) ?? "idle";
}

/** The latest visible chat text for the one-line roster preview. */
export function atomPreview(events: readonly AgentEvent[] = []) {
  for (let i = events.length - 1; i >= 0; i--) {
    const { payload, subagent } = events[i];
    if (subagent) continue;
    const text = payload.type === "turn_completed" ? payload.finalText
      : payload.type === "assistant_text" || payload.type === "user_message" ? payload.text : null;
    if (!text?.trim()) continue;
    const reply = payload.type === "user_message" && !payload.from ? parseAtomReply(text) : null;
    const preview = (reply?.message ?? text).trim();
    if (preview) return preview.slice(0, 160);
  }
}
