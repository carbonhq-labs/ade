import { avatarSeed } from "./avatarSeed";
import { CREW_COLORS, CREW_SHAPES } from "./crewShapes";

export type CrewAvatarState = "default" | "working" | "done" | "sleeping";

/// A crew session's face, fixed by its id so it survives retitles and reloads.
/// `seed` (0–1) staggers blinks and hops so a stack of siblings never moves in unison.
export function crewAvatar(sessionId: string) {
  // From the hash's high bits, never `% n`: FNV-1a's lowest bit is the parity of
  // the text, the same for an id with and without a suffix, so two even list
  // lengths left half the shape and colour pairs unreachable.
  const pick = <T,>(list: readonly T[], text: string) => list[Math.floor((avatarSeed(text) / 2 ** 32) * list.length)];
  return {
    shape: pick(CREW_SHAPES, sessionId),
    color: pick(CREW_COLORS, `${sessionId}:color`),
    seed: avatarSeed(`${sessionId}:seed`) / 2 ** 32,
  };
}

/// A question looks around, a running turn works, an unread finish spins, and a seen one sleeps.
export function crewAvatarState({ busy, asking, unread = false }: {
  busy: boolean;
  asking: boolean;
  unread?: boolean;
}): CrewAvatarState {
  if (asking) return "default";
  if (busy) return "working";
  return unread ? "done" : "sleeping";
}
