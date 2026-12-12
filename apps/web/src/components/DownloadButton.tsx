"use client";

import { useEffect, useState } from "react";
import { AppleGlyph } from "@/components/AppleGlyph";
import { posthog } from "@/lib/posthog";

/// Keep platform choice on one page and count which entry point brought the reader there.
export function DownloadButton({
  className,
  label,
  from,
}: {
  className?: string;
  label?: string;
  from?: "nav" | "hero" | "cta";
}) {
  const [mac, setMac] = useState(false);
  useEffect(() => { setMac(/Macintosh|MacIntel/i.test(navigator.userAgent)); }, []);
  return (
    <a
      href={mac ? "/download/macos" : "/download"}
      onClick={() =>
        posthog.capture("download", { platform: mac ? "macos" : "selection", from }, { transport: "sendBeacon" })
      }
      className={className ?? "inline-flex items-center gap-2 rounded-full bg-foreground px-5 py-2.5 text-sm font-medium text-background transition-opacity hover:opacity-90"}
    >
      {mac && <AppleGlyph className="size-4" />}
      {label ?? (mac ? "Download for macOS" : "Download Carbon")}
    </a>
  );
}
