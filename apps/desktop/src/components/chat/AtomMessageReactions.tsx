import { useContext, useRef, useState } from "react";

import { AtomConversation } from "@/components/atoms/AtomConversation";
import { Button } from "@/components/ui/button";
import { MESSAGE_REACTIONS, MESSAGE_REACTION_CHOICES, type MessageReaction } from "@/lib/messageReactions";
import MessageReactionPicker from "./MessageReactionPicker";

type Change = { emoji: MessageReaction; on: boolean };
const EMPTY: readonly MessageReaction[] = [];

export function useAtomMessageReactions(messageId: string | undefined, align: "start" | "end") {
  const atom = useContext(AtomConversation);
  const [pending, setPending] = useState<Change | null>(null);
  const [error, setError] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  if (!atom?.react || !atom.reactions || !messageId) return null;
  const { react } = atom;

  const saved = atom.reactions?.[messageId] ?? EMPTY;
  const selected = MESSAGE_REACTION_CHOICES.filter((emoji) => pending?.emoji === emoji ? pending.on : saved.includes(emoji));
  const choose = async (emoji: MessageReaction) => {
    if (pending) return;
    const on = !saved.includes(emoji);
    setPending({ emoji, on });
    setError("");
    try {
      await react(messageId, emoji, on);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setPending(null);
    }
  };

  const picker = <MessageReactionPicker selected={selected} onSelect={(emoji) => void choose(emoji)}
    align={align} busy={!!pending} triggerRef={triggerRef} />;
  const row = (selected.length > 0 || error) && (
    <div className="flex basis-full flex-col gap-1" data-message-reactions="">
      {selected.length > 0 && (
        <div role="group" aria-label="Reactions" className={`flex flex-wrap gap-1 ${align === "end" ? "justify-end" : "justify-start"}`}>
          {selected.map((emoji) => {
            const { label, glyph } = MESSAGE_REACTIONS[emoji];
            return (
              <Button key={emoji} type="button" size="xs" variant="outline" aria-pressed="true"
                aria-label={`Remove ${label} reaction`} aria-disabled={!!pending}
                className="rounded-full border-ring/35 bg-muted/50 px-1.5 text-sm transition-colors hover:border-ring"
                onClick={(event) => {
                  if (pending) return;
                  if (event.detail === 0) triggerRef.current?.focus();
                  void choose(emoji);
                }}>
                <span aria-hidden="true">{glyph}</span>
              </Button>
            );
          })}
        </div>
      )}
      {error && <p role="alert" className="text-ui text-destructive">Couldn’t save reaction. {error}</p>}
    </div>
  );
  return { picker, row };
}
