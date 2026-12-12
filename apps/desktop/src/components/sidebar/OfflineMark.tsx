import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { Offline } from "@/lib/wake";

/// The note after a remote project's name while its server cannot answer. A
/// failed wake's message opens from it in a tooltip. `focusable` gives the
/// note a tab stop of its own; a mark inside a `<button>` cannot take one, so
/// that button names the message through `aria-describedby` instead.
export default function OfflineMark({
  offline,
  focusable,
  className,
}: {
  offline: Offline;
  focusable: boolean;
  className?: string;
}) {
  const note = <span className={cn("shrink-0 text-ui text-muted-foreground/60", className)}>{offline.note}</span>;
  if (!offline.reason) return note;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={focusable ? 0 : undefined}
          aria-label={focusable ? `${offline.note}: ${offline.reason}` : undefined}
          className={cn(
            "shrink-0 rounded-sm text-ui text-destructive/80 underline decoration-dotted underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring",
            className,
          )}
        >
          {offline.note}
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" className="max-w-80 whitespace-pre-line">
        {offline.reason}
      </TooltipContent>
    </Tooltip>
  );
}
