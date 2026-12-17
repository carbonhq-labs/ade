import { useContext, useState, type ComponentProps, type ReactNode } from "react";

import AtomAvatar, { ATOM_PRESENCE_LABEL } from "@/components/atoms/AtomAvatar";
import { AtomConversation } from "@/components/atoms/AtomConversation";
import Orb from "@/components/Orb";
import { useNow } from "@/hooks/useNow";
import { compactTokens, elapsedWords } from "@/lib/format";

/// "Thinking" is one of these rather than a label the harness switches on. It is
/// accurate often enough, and a word that changes under the reader — Working
/// becoming Thinking a second later — draws more attention to itself than the
/// distinction is worth. Nobody is waiting to be told which kind of wait this is.
const LABELS = ["Working", "Cooking", "Brewing", "Thinking"];

/// The gap-filler for every stretch where the agent is busy and the transcript
/// has nothing to show — the wait before a turn's first output, and the wait
/// after each tool result while the model composes its next move.
export default function WorkingIndicator({
  tokens = 0,
  startedAt = null,
}: {
  /// Live reasoning-token estimate. Hidden at zero — every wait starts there,
  /// and "0 tokens" reads as stalled rather than as starting.
  tokens?: number;
  /// When the turn began (`turnStartedAt`), so the clock counts the whole turn
  /// rather than this wait. No clock without one.
  startedAt?: string | null;
}) {
  // Picked once per mount, so it's one word per wait rather than one per render.
  // The indicator unmounts as soon as content takes over, so each wait still
  // draws its own word.
  const atom = useContext(AtomConversation);
  const [label] = useState(() => LABELS[Math.floor(Math.random() * LABELS.length)]);

  return (
    <OrbLine state="working" label={atom ? ATOM_PRESENCE_LABEL[atom.presence] : label}>
      {/* The clock and the count are dimmer than the label and deliberately
          unshimmered: they are the parts of this row that really move, so they
          don't need the animation to say so, and pairing the two was noisy. */}
      {startedAt && <TurnClock startedAt={startedAt} />}
      {tokens > 0 && (
        <span className="text-chat text-muted-foreground/60 tabular-nums">
          {compactTokens(tokens)} tokens
        </span>
      )}
    </OrbLine>
  );
}

/// The turn's running time. Its own component so the once-a-second tick
/// re-renders this span alone, not the indicator or the transcript around it.
export function TurnClock({ startedAt }: { startedAt: string }) {
  const now = useNow(true);
  const start = Date.parse(startedAt);
  if (Number.isNaN(start)) return null;
  // Off, inside the row's polite region, or a screen reader reads it every second.
  return (
    <span role="timer" aria-live="off" className="text-chat text-muted-foreground/60 tabular-nums">
      {elapsedWords(now - start)}
    </span>
  );
}

/// A live wait drawn inline with the transcript: a 20px orb and a shimmering
/// label. Each wait takes its own orb state so they read as different
/// activities at a glance.
export function OrbLine({
  state,
  label,
  children,
}: {
  state: ComponentProps<typeof Orb>["state"];
  label: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2" aria-live="polite">
      <ChatActivityMark state={state} />

      <span className="shimmer-text text-chat">{label}</span>

      {children}
    </div>
  );
}

export function ChatActivityMark({ state, variant }: Pick<ComponentProps<typeof Orb>, "state" | "variant">) {
  const atom = useContext(AtomConversation);
  return atom
    ? <AtomAvatar look={atom.look} presence={atom.presence} size={26} />
    : <Orb state={state} variant={variant} />;
}
