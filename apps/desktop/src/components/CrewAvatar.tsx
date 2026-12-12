import { memo, useEffect, useRef, useState } from "react";
import { BotAvatar } from "bot-avatars";

import { useTheme } from "@/hooks/useTheme";
import { crewAvatar, type CrewAvatarState } from "@/lib/crewAvatars";
import { cn } from "@/lib/utils";

const waiting = new Map<Element, () => void>();
let watcher: IntersectionObserver | null = null;

/// Calls `seen` once `el` first comes within a screen of the viewport, through one shared observer.
function whenSeen(el: Element, seen: () => void) {
  watcher ??= new IntersectionObserver((records) => {
    for (const record of records) {
      if (!record.isIntersecting) continue;
      waiting.get(record.target)?.();
      waiting.delete(record.target);
      watcher?.unobserve(record.target);
    }
  }, { rootMargin: "100% 0px" });
  waiting.set(el, seen);
  watcher.observe(el);
  return () => { waiting.delete(el); watcher?.unobserve(el); };
}

/// A crew session's character, the same shape and colour wherever that session is named.
/// `lazy` holds the character back until its spot nears the screen: a long transcript
/// carries hundreds, and each building its renderer on mount stalled the backfill (#400).
export default memo(function CrewAvatar({ sessionId, state = "default", size = 24, className, lazy = false }: {
  sessionId: string;
  state?: CrewAvatarState;
  size?: number;
  className?: string;
  lazy?: boolean;
}) {
  const spot = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(!lazy);
  useEffect(() => {
    if (shown || !spot.current) return;
    return whenSeen(spot.current, () => setShown(true));
  }, [shown]);
  const { shape, color, seed } = crewAvatar(sessionId);
  // The library's `auto` reads `data-theme`, which here names the palette, and
  // finds no `light` class in light mode, so it would follow the OS instead.
  const { resolvedMode } = useTheme();
  // The library's own `working` hops and spins without pause. Working is its idle
  // rig instead, held near the front, quicker and never leaving the ground: an
  // agent reading, its eyes darting, rather than one bouncing on the spot.
  // Done is the same rig's jump with no height and no squash: a turn in place,
  // every few seconds, until the reader opens the session.
  const motion = state === "working" ? { state: "default" as const, turn: 0.35, speed: 1.5, jumpEvery: 0 }
    : state === "done" ? { state: "default" as const, turn: 0.4, jumpEvery: 3.5, jumpHeight: 0, jumpTime: 0.8,
      jumpSquash: 0, jumpStretch: 0, jumpLean: 0 }
    : { state };
  // The canvas overscans with inline negative margins for hops and turns, so the
  // wrapper is what layout sees: a parent's `space-x` or margin can't move it.
  return (
    <span ref={spot} aria-hidden data-crew-avatar={shape.id} data-state={state}
      className={cn("inline-flex shrink-0 align-middle", className)} style={{ width: size, height: size }}>
      {/* `circle` only places the face, centred at full scale; the outline is ours.
          `shadow` 0 paints the side as the front, so a turn shows one colour. */}
      {shown && <BotAvatar type="circle" path={shape.d} color={color} saturation={1} shading="flat" shadow={0}
        highlight={0} seed={seed} size={size} theme={resolvedMode} interactive={false} aria-hidden {...motion} />}
    </span>
  );
});
