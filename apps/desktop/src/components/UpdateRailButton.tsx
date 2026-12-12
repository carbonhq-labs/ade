import { Download } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { UpdateStatus } from "@/types/events";

/// The update offer, at the rail's foot above usage. The rail is always drawn,
/// so an update found while the sidebar is collapsed is still on screen.
///
/// Shown from the moment a download starts, so the reader sees an update coming
/// rather than one appearing from nowhere; it only installs once ready.
export default function UpdateRailButton({
  status,
  blocked,
  failure,
  onInstall,
}: {
  status: UpdateStatus | null;
  /// A turn is in flight somewhere, and installing relaunches the app.
  blocked: boolean;
  /// `updateFailure`'s sentence. Said here too, since the sidebar row that
  /// also says it is gone while the sidebar is collapsed.
  failure: string | null;
  onInstall: () => void;
}) {
  if (!status) return null;

  const downloading = status.state === "downloading";
  const percent = downloading ? status.percent : null;
  const waiting = downloading || blocked;
  const label = downloading
    ? `Downloading v${status.version}${percent === null ? "" : ` · ${percent}%`}`
    : blocked
      ? "Waiting for the running turn to finish."
      : failure
        ? `${failure} Click to try again.`
        : `Restart to update to v${status.version}`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* `aria-disabled` rather than `disabled`: a disabled button fires no
            pointer events, so the tooltip saying why could never open. */}
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          aria-disabled={waiting}
          onClick={() => !waiting && onInstall()}
          className={cn(
            "relative size-9 transition-none hover:bg-sidebar-accent/50 active:not-aria-[haspopup]:translate-y-0 aria-disabled:cursor-default dark:hover:bg-sidebar-accent/50",
            blocked && !downloading && "opacity-60",
          )}
        >
          <span aria-hidden className="flex size-6.5 shrink-0 items-center justify-center rounded-full bg-accent-update text-accent-update-foreground">
            <Download className={cn("size-4", downloading && percent === null && "animate-pulse motion-reduce:animate-none")} />
          </span>
          {downloading && percent !== null && (
            <span aria-hidden className="absolute inset-x-1.5 bottom-0 h-0.5 overflow-hidden rounded-full bg-accent-update/30">
              <span className="block h-full rounded-full bg-accent-update transition-[width] duration-200 ease-out" style={{ width: `${percent}%` }} />
            </span>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}
