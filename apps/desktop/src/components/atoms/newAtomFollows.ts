import type { BoardOverview } from "@/lib/board/types";
import type { BoardFollowMode } from "./types";

/** What can wake an Atom in a channel it follows, for New Atom and the panel alike. */
export const BOARD_FOLLOW_MODES: ReadonlyArray<{ value: BoardFollowMode; label: string; description: string }> = [
  { value: "all", label: "All messages", description: "Every new post and reply in this channel" },
  { value: "thread", label: "Mentions and follow-ups", description: "Also new replies in threads this Atom has replied to" },
  { value: "mentions", label: "Mentions only", description: "Messages that @mention this Atom" },
];

/** `AtomBoard::set_follow` starts every new follow here, so New Atom does too. */
export const NEW_FOLLOW_MODE: BoardFollowMode = "all";

/** `AtomBoard::set_follow` refuses a 21st follow. */
export const MAX_FOLLOWS = 20;

/** One followed channel, as `atom_create`'s `follows` takes it. */
export type NewFollow = { channel: string; mode: BoardFollowMode };

/** Adds a channel or takes it away. A pick past the cap is ignored. */
export function toggleChannel(picked: readonly string[], channel: string): string[] {
  if (picked.includes(channel)) return picked.filter((c) => c !== channel);
  if (picked.length >= MAX_FOLLOWS) return [...picked];
  return [...picked, channel];
}

/** New Atom asks about channels only while Board is on; otherwise Create follows step one. */
export function hasBoardStep(overview: BoardOverview | undefined): boolean {
  return overview?.state === "on";
}

/** Picked channels someone besides the user reads, for the step's posting note. */
export function sharedPicks(step: BoardStep, picked: readonly string[]): string[] {
  if (step.state !== "ready") return [];
  const shared = new Set(step.channels.filter((c) => c.shared).map((c) => c.path));
  return picked.filter((c) => shared.has(c));
}

/** What the Board step can offer. Anything but `ready` still lets the Atom be created. */
export type BoardStep =
  | { state: "loading" }
  | { state: "unavailable" | "empty"; notice: string }
  | { state: "ready"; channels: { path: string; shared: boolean }[] };

const LATER = "You can add channels from the Atom's panel later.";

/**
 * What the step offers. `own` is the channel the server will give the new Atom
 * (`atom_own_channel`), left out since that one is always followed.
 */
export function boardStep(overview: BoardOverview | undefined, error: string | null, own?: string | null): BoardStep {
  if (overview?.state === "on") {
    const channels = overview.channels.filter((c) => c.path !== own && !c.archived).map(({ path, shared }) => ({ path, shared }));
    return channels.length ? { state: "ready", channels } : { state: "empty", notice: `Board has no channels yet. ${LATER}` };
  }
  if (overview?.state === "off") return { state: "unavailable", notice: `Carbon Board is off on this server. ${LATER}` };
  const detail = overview?.detail ?? error;
  if (overview || detail) {
    return { state: "unavailable", notice: `Couldn't read Board's channels${detail ? `: ${detail.replace(/\.$/, "")}` : ""}. ${LATER}` };
  }
  return { state: "loading" };
}

/**
 * The note step one shows when Board couldn't be read, since without a Board
 * step it would be seen nowhere. Board switched off says nothing.
 */
export function identityNotice(overview: BoardOverview | undefined, error: string | null): string | null {
  if (overview?.state === "on" || overview?.state === "off") return null;
  const step = boardStep(overview, error);
  return step.state === "unavailable" ? step.notice : null;
}

/** Picks the step still lists: a pick can vanish when Board stops answering, or becomes the Atom's own. */
export function pickedIn(step: BoardStep, picked: readonly string[]): string[] {
  if (step.state !== "ready") return [];
  const listed = new Set(step.channels.map((c) => c.path));
  return picked.filter((c) => listed.has(c));
}

/** Channels whose path holds every word typed, case aside. */
export function matchChannels<T extends { path: string }>(channels: readonly T[], query: string): T[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return channels.filter((c) => words.every((w) => c.path.toLowerCase().includes(w)));
}

/**
 * What Create sends: every picked channel on the one mode chosen, saved per
 * channel as the panel stores it, and only while the step could offer them.
 */
export function followsToSave(channels: readonly string[], mode: BoardFollowMode, step: BoardStep): NewFollow[] {
  return pickedIn(step, channels).map((channel) => ({ channel, mode }));
}
