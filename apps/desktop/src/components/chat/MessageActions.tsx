import { Check, Copy, Ellipsis, FileText, Reply, X } from "lucide-react";
import { useContext, useRef, useState, type ReactNode } from "react";

import { focusComposer } from "@/lib/composerFocus";
import { useChatSession } from "@/hooks/useChatSession";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AtomConversation } from "@/components/atoms/AtomConversation";
import { setAtomReply } from "@/hooks/useAtomReply";
import { useCopied } from "@/hooks/useCopied";
import { messageTime } from "@/lib/format";
import { cn } from "@/lib/utils";

/// Thread replies quote the rendered text. Copy Markdown keeps the original source.
export default function MessageActions({
  text,
  thread = false,
  ts,
  copyLabel = "Copy message",
  tooltipAlign = "end",
  reactionPicker,
}: {
  text: string;
  thread?: boolean;
  ts?: string;
  copyLabel?: string;
  tooltipAlign?: "start" | "end";
  reactionPicker?: ReactNode;
}) {
  const atom = useContext(AtomConversation);
  const { sessionId, canReply } = useChatSession();
  const actions = useRef<HTMLDivElement>(null);
  const plain = () => thread ? actions.current?.parentElement?.querySelector<HTMLElement>(".assistant-prose")?.innerText ?? text : text;
  const replyTo = atom?.sessionId ?? (canReply ? sessionId : null);
  const [copied, copy, failed] = useCopied<true>();
  const [open, setOpen] = useState(false);
  const [pointerOver, setPointerOver] = useState(false);
  const time = ts ? messageTime(ts) : "";
  const label = failed ? "Couldn't copy" : copied ? "Copied" : copyLabel;
  const settled = copied !== null || failed;

  return (
    // `will-change` keeps the row on its own layer for good. WebKit lifts it
    // onto one only for the fade, at a fractional offset, then repaints it
    // pixel-snapped once the fade ends, so the icon jumped a pixel after it
    // appeared.
    <div ref={actions} role="group" aria-label="Message actions"
      className={cn(
        thread && "thread-actions",
        "message-actions flex items-center gap-1 opacity-0 will-change-[opacity] transition-opacity duration-150 group-hover/message:opacity-100 focus-within:opacity-100 has-aria-expanded:opacity-100",
        reactionPicker && "[@media(hover:none)]:opacity-100",
        settled && "opacity-100",
      )}
    >
      {time && <time dateTime={ts} className={cn("message-time pr-1 text-ui text-muted-foreground tabular-nums", thread && "pl-1")}>{time}</time>}
      {/* Radix closes a tooltip on the click that triggered it and reopens it
          only on the next pointer move, so the label vanished under a still
          cursor. The pointer and the answer both hold it open instead. */}
      {text && <Tooltip open={open || pointerOver || settled} onOpenChange={setOpen}>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={label}
            className="text-muted-foreground"
            onPointerEnter={() => setPointerOver(true)}
            onPointerLeave={() => setPointerOver(false)}
            onClick={() => void copy(plain(), true)}
          >
            {failed ? (
              <X className="text-destructive" />
            ) : copied ? (
              <Check />
            ) : (
              <Copy />
            )}
          </Button>
        </TooltipTrigger>
        {/* Pinned to one edge: centred, the label's width
            change between "Copy message" and "Copied" slid it sideways. */}
        <TooltipContent align={tooltipAlign}>{label}</TooltipContent>
      </Tooltip>}
      {replyTo && text && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button type="button" variant="ghost" size="icon-xs" aria-label="Reply" className="text-muted-foreground"
              onClick={() => {
                setAtomReply(replyTo, plain());
                if (atom) atom.editor.current?.focus();
                else focusComposer();
              }}>
              <Reply />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Reply</TooltipContent>
        </Tooltip>
      )}
      {reactionPicker}
      {thread && <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-xs" aria-label="More message actions"><Ellipsis /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => void copy(text, true)}><FileText />Copy Markdown</DropdownMenuItem>
          {!reactionPicker && <DropdownMenuItem disabled>Reactions unavailable</DropdownMenuItem>}
        </DropdownMenuContent>
      </DropdownMenu>}
      <span className="sr-only" aria-live="polite">
        {settled ? label : ""}
      </span>
    </div>
  );
}
