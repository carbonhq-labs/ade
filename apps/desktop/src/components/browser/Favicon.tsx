import { useEffect, useState, type ReactNode } from "react";

import CarbonIcon from "@/components/CarbonIcon";
import { TabActivityOrb } from "@/components/layout/TabActivity";
import { useDriven } from "@/lib/browser";
import { cn } from "@/lib/utils";

/// The page's icon, or Carbon's mark until one arrives or where the site has
/// none. A tab or a history entry, which carries no error and no id. A tab the
/// agent is driving draws the orb instead, so the reader knows their clicks
/// would land in the middle of its work. `fallback` replaces Carbon's mark,
/// for an icon that stands for a link rather than a tab.
export default function Favicon({
  tab,
  fallback,
  className,
}: {
  tab: { id?: number; favicon: string; error?: string | null };
  fallback?: ReactNode;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  const driven = useDriven(tab.id);
  useEffect(() => setBroken(false), [tab.favicon]);
  // The sphere fills only 80% of its box and its edge dots fade, so it is
  // drawn at 18px and pulled back into the favicon's 14px slot. The label
  // stays fixed, since the orb remounts whenever it changes; what the agent
  // is doing goes in the tooltip.
  if (driven) {
    return <TabActivityOrb description={driven} />;
  }
  // `data:,` is how a page says it has no icon (example.com does), and WebKit
  // draws its broken-image box for it with neither `load` nor `error` firing.
  if (!tab.favicon || /^data:[^,]*,$/.test(tab.favicon) || broken || tab.error) {
    return fallback ?? <CarbonIcon className="size-3.5 opacity-60" />;
  }
  return (
    <img
      src={tab.favicon}
      alt=""
      className={cn("size-3.5 shrink-0 rounded-[2px]", className)}
      onError={() => setBroken(true)}
      // An icon that decodes to nothing draws the same box.
      onLoad={(e) => e.currentTarget.naturalWidth === 0 && setBroken(true)}
    />
  );
}

/// A page's host, for a tab whose page has no title yet.
export function hostOf(url: string) {
  try {
    return new URL(url).host || url;
  } catch {
    return url || "New tab";
  }
}
