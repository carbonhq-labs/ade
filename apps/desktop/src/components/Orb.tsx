import { useWorkspacePreview } from "@/components/WorkspacePreview";
import LogoOrb from "@/components/LogoOrb";
import { cn } from "@/lib/utils";

/// Every state a call site asks for.
export type MarkState =
  | "idle"
  | "working"
  | "reasoning"
  | "searching"
  | "background"
  | "retrying"
  | "compacting"
  | "waiting";

/// The activity mark: Carbon's orb logo, its dots moving per state (CBN-222),
/// in the page's ink and on a layer of its own. Before it, AICSS's lattice orb
/// (CBN-173), kept beside it in demo/activity-mark.html.
///
/// It draws in `currentColor`, and `text-foreground` is the default because most
/// sites sit it in a muted timestamp slot, where inheriting would dim the one
/// thing in the row that says work is happening.
///
/// `will-change: transform` gives it a compositing layer of its own. A small
/// animating element paints into its parent's layer — so each mark in a sidebar
/// row was repainting the whole document's tile set at animation rate, which on
/// WebKit fed a leak of retired backing stores at ~1GB per hour of use
/// (DRA-159). On its own layer a frame repaints the mark and nothing else.
///
/// `variant` is the dotted orb's prop, still passed by some sites, and ignored.
export default function Orb({
  state = "idle",
  size = 20,
  speed,
  paused,
  label,
  className,
}: {
  state?: MarkState;
  variant?: string;
  size?: number;
  speed?: number;
  paused?: boolean;
  label?: string;
  className?: string;
}) {
  const preview = useWorkspacePreview();
  // Callers position the mark through `className` (FloatingComposer pins it
  // `absolute`), so it sits on the outermost element. Most sites set the mark
  // beside a visible label, so without one of ours it is decoration and reading
  // both would say the state twice.
  return (
    <span
      aria-hidden={label ? undefined : true}
      className={cn("inline-flex shrink-0 text-foreground will-change-transform", className)}
    >
      {preview ? <preview.Activity state={state} size={size} speed={speed} paused={paused} label={label} /> :
        <LogoOrb state={state} size={size} speed={speed} paused={paused} label={label} />}
    </span>
  );
}
