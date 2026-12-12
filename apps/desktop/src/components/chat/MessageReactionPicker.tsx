import { SmilePlus } from "lucide-react";
import { Popover, Toolbar } from "radix-ui";
import type { Ref } from "react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { MESSAGE_REACTIONS, MESSAGE_REACTION_CHOICES, type MessageReaction } from "@/lib/messageReactions";

export default function MessageReactionPicker({ selected, onSelect, align = "end", busy, triggerRef }: {
  selected: readonly MessageReaction[];
  onSelect: (emoji: MessageReaction) => void;
  align?: "start" | "end";
  busy?: boolean;
  triggerRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <Popover.Root>
      <Tooltip>
        <TooltipTrigger asChild>
          <Popover.Trigger asChild>
            <Button ref={triggerRef} type="button" variant="ghost" size="icon-xs" aria-label="Add reaction"
              aria-disabled={busy || undefined} className="message-reaction-trigger text-muted-foreground"
              onClick={(event) => { if (busy) event.preventDefault(); }}>
              <SmilePlus />
            </Button>
          </Popover.Trigger>
        </TooltipTrigger>
        <TooltipContent>Add reaction</TooltipContent>
      </Tooltip>
      <Popover.Portal>
        <Popover.Content aria-label="Choose a reaction" side="top" align={align} sideOffset={5} collisionPadding={8}
          className="z-50 max-w-(--radix-popover-content-available-width) origin-(--radix-popover-content-transform-origin) overflow-x-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 backdrop-blur-xl">
          <Toolbar.Root aria-label="Emoji reactions" orientation="horizontal" loop className="flex w-max items-center gap-0.5">
            {MESSAGE_REACTION_CHOICES.map((emoji) => {
              const { glyph, label } = MESSAGE_REACTIONS[emoji];
              return (
                <Popover.Close key={emoji} asChild>
                  <Toolbar.Button asChild>
                    <Button type="button" variant="ghost" size="icon" aria-label={label} aria-pressed={selected.includes(emoji)}
                      className="text-base transition-colors aria-pressed:bg-muted aria-pressed:border-ring/30"
                      onClick={() => onSelect(emoji)}>
                      <span aria-hidden="true">{glyph}</span>
                    </Button>
                  </Toolbar.Button>
                </Popover.Close>
              );
            })}
          </Toolbar.Root>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
