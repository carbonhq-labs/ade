import { useId } from "react";
import { ORB_PATH } from "@/lib/orbDots";
import { cn } from "@/lib/utils";

/// The halftone mark inherits the surrounding chrome’s color.
export default function CarbonIcon({ className }: { className?: string }) {
  // Each instance needs its own clip id; useId's colons are not safe in url().
  const clip = `carbon-orb-${useId().replace(/[^\w-]/g, "")}`;
  return (
    <svg viewBox="0 0 640 640" fill="currentColor" aria-hidden="true" className={cn("size-4 shrink-0", className)}>
      <clipPath id={clip}>
        <circle cx="320" cy="320" r="320" />
      </clipPath>
      <path clipPath={`url(#${clip})`} d={ORB_PATH} />
    </svg>
  );
}
