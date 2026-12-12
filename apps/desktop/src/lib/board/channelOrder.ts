import type { BoardChannel } from "./types";

/// One move as `board_channel_move` takes it: the channel lands just before
/// `before`, or last when `before` is null.
export type ChannelMove = { path: string; before: string | null };

type Placed = Pick<BoardChannel, "path" | "atomId" | "archived">;

/// The channels the sidebar's Channels section lists, and the only ones a move
/// places: an Atom's own channel and an archived one keep where they are.
export function orderable(channel: Placed): boolean {
  return !channel.atomId && !channel.archived;
}

/// The server's move, run locally so it draws before the write answers. An
/// anchor that is gone, archived or an Atom's channel means last, as there.
/// An unknown or unorderable channel answers the list unchanged.
export function applyChannelMove<T extends Placed>(channels: readonly T[], move: ChannelMove): readonly T[] {
  const from = channels.findIndex((c) => c.path === move.path);
  if (from < 0 || !orderable(channels[from])) return channels;
  const rest = channels.filter((_, i) => i !== from);
  let at = rest.findIndex((c) => c.path === move.before && orderable(c));
  if (at < 0) {
    at = from;
    for (let i = rest.length - 1; i >= 0; i--) if (orderable(rest[i])) {
      at = i + 1;
      break;
    }
  }
  return [...rest.slice(0, at), channels[from], ...rest.slice(at)];
}

/// Whether a move changes anything: a drop in front of itself, or in front of
/// the channel already after it, leaves the order as it was.
export function changesChannelOrder(channels: readonly Placed[], move: ChannelMove): boolean {
  const next = applyChannelMove(channels, move);
  return next !== channels && next.map((c) => c.path).join("\n") !== channels.map((c) => c.path).join("\n");
}

/// Move up or down one place among `shown`, the channels the sidebar lists.
/// `null` at either end.
export function stepChannelMove(shown: readonly Placed[], path: string, delta: -1 | 1): ChannelMove | null {
  const side = shown.filter(orderable);
  const i = side.findIndex((c) => c.path === path);
  const to = i + delta;
  if (i < 0 || to < 0 || to >= side.length) return null;
  // In front of the channel it passes going up; in front of the one after that going down.
  const before = delta < 0 ? side[to].path : (side[to + 1]?.path ?? null);
  return { path, before };
}

/// The sentence a screen reader hears once a move lands.
export function channelMoveAnnouncement(channels: readonly Placed[], path: string): string {
  const at = positionIn(channels, path);
  return at ? `${path} moved to ${at}.` : "";
}

/// "position 2 of 3 in Channels", or "" for a channel the section doesn't list.
function positionIn(channels: readonly Placed[], path: string): string {
  const side = channels.filter(orderable);
  const i = side.findIndex((c) => c.path === path);
  return i < 0 ? "" : `position ${i + 1} of ${side.length} in Channels`;
}

/// A refused move, carrying the channels drawn once it dropped out, so the
/// refusal can say where the channel really is.
export class ChannelMoveRefused extends Error {
  constructor(readonly reason: unknown, readonly channels: readonly Placed[]) {
    super(String(reason).replace(/^Error: /, ""));
  }
}

export type ChannelMoveResult = { ok: boolean; message: string };

/// Sends a move and answers what the reader should hear: where the channel
/// landed, read off the server's channels when `send` answers them, or why it
/// didn't and, for a `ChannelMoveRefused`, where it is instead. `send` is
/// called before the first await, so its optimistic draw lands in the same
/// frame as the action.
export async function sendChannelMove(
  channels: readonly Placed[],
  move: ChannelMove,
  send: (move: ChannelMove) => Promise<{ channels: readonly Placed[] } | void>,
): Promise<ChannelMoveResult> {
  try {
    const answer = await send(move);
    return { ok: true, message: channelMoveAnnouncement(answer?.channels ?? applyChannelMove(channels, move), move.path) };
  } catch (e) {
    const refused = e instanceof ChannelMoveRefused ? e : undefined;
    const reason = String(refused ? refused.reason : e).replace(/^Error: /, "");
    const at = refused ? positionIn(refused.channels, move.path) : "";
    const message = [`Could not move ${move.path}.`, reason, at && `${move.path} is at ${at}.`].filter(Boolean).join(" ");
    return { ok: false, message };
  }
}
