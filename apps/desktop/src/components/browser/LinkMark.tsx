import { Link2 } from "lucide-react";
import type { SimpleIcon } from "simple-icons";

import Favicon from "@/components/browser/Favicon";
import { useKnownFavicon } from "@/lib/browser";
import { linkMark } from "@/lib/linkMark";

/// A service's mark, drawn in the text's colour unless `fill` says otherwise.
export function BrandMark({ icon, className, fill = "currentColor" }: { icon: SimpleIcon; className?: string; fill?: string }) {
  return <svg aria-hidden className={className} viewBox="0 0 24 24" fill={fill}><path d={icon.path} /></svg>;
}

/// The icon before a link, best first: its service's mark; the icon the site
/// declared, where Carbon's browser has shown it (`historySession` names the
/// browser whose history counts too); the site's `/favicon.ico`; a link glyph.
/// Each icon that fails to load hands over to the next ([linkMark]).
///
/// [linkMark]: ../../lib/linkMark.ts
export default function LinkMark({ href, className, historySession }: { href: string; className?: string; historySession?: string }) {
  const mark = linkMark(href);
  const declared = useKnownFavicon(href, historySession);
  const generic = <Link2 aria-hidden data-mark="generic" className={className} />;
  if (mark.kind === "brand") return <BrandMark icon={mark.icon} className={className} />;
  if (mark.kind === "generic") return generic;
  const root = <Favicon tab={{ favicon: mark.src }} fallback={generic} className={className} />;
  if (!declared || declared === mark.src) return root;
  return <Favicon tab={{ favicon: declared }} fallback={root} className={className} />;
}
