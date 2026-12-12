import { GitPullRequest, Globe } from "lucide-react";
import { siGitlab } from "simple-icons";
import type { ComponentProps } from "react";

import { BrandMark } from "@/components/browser/LinkMark";
import { brandOf, safeLinkUrl } from "@/lib/linkMark";
import { openLink } from "@/lib/openLink";
import { cn } from "@/lib/utils";

function SourceMark({ href }: { href: string }) {
  const url = safeLinkUrl(href);
  if (!url) return null;
  if (url.hostname === "github.com" && /^\/[^/]+\/[^/]+\/pull\/\d+(?:\/|$)/.test(url.pathname)) {
    return <GitPullRequest aria-hidden className="atom-source-mark" />;
  }
  const brand = brandOf(url.hostname);
  if (!brand) return <Globe aria-hidden className="atom-source-mark" />;
  return <BrandMark icon={brand} className="atom-source-mark" fill={brand === siGitlab ? "#" + brand.hex : undefined} />;
}

export default function AtomLink({ href, children, className, ...props }: ComponentProps<"a">) {
  return (
    <a {...props} href={href} className={cn(className, "atom-link")} onClick={event => {
      if (!href) return;
      event.preventDefault();
      openLink(href, event);
    }}>
      {href && <SourceMark href={href} />}{children}
    </a>
  );
}
