import {
  siAtlassian,
  siCloudflare,
  siDiscord,
  siFigma,
  siGithub,
  siGitlab,
  siGoogledocs,
  siGoogledrive,
  siLinear,
  siLoom,
  siMiro,
  siNetlify,
  siNotion,
  siNpm,
  siPosthog,
  siSentry,
  siStripe,
  siSupabase,
  siVercel,
  siYoutube,
  type SimpleIcon,
} from "simple-icons";

/// Hosts with a mark of their own, matched on the host or any subdomain of
/// it, so `gist.github.com` and `dashboard.stripe.com` light up with their
/// service. `vercel.app` and `netlify.app` are the deploy previews.
const BRANDS: [string[], SimpleIcon][] = [
  [["github.com"], siGithub],
  [["gitlab.com"], siGitlab],
  [["vercel.com", "vercel.app"], siVercel],
  [["linear.app"], siLinear],
  [["figma.com"], siFigma],
  [["notion.so", "notion.site"], siNotion],
  [["docs.google.com"], siGoogledocs],
  [["drive.google.com"], siGoogledrive],
  [["sentry.io"], siSentry],
  [["stripe.com"], siStripe],
  [["supabase.com", "supabase.co"], siSupabase],
  [["cloudflare.com"], siCloudflare],
  [["atlassian.net", "atlassian.com"], siAtlassian],
  [["netlify.com", "netlify.app"], siNetlify],
  [["npmjs.com"], siNpm],
  [["posthog.com"], siPosthog],
  [["youtube.com", "youtu.be"], siYoutube],
  [["loom.com"], siLoom],
  [["miro.com"], siMiro],
  [["discord.com", "discord.gg"], siDiscord],
];

/// `href` as an address Carbon's browser may open, or `null`. Only `http(s)`
/// passes: `javascript:`, `data:` and the like never reach an anchor's href.
export function safeLinkUrl(href: string | null | undefined): URL | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  return url.protocol === "http:" || url.protocol === "https:" ? url : null;
}

/// The known service a host belongs to, or `null`.
export function brandOf(host: string): SimpleIcon | null {
  const name = host.toLowerCase().replace(/\.$/, "");
  for (const [domains, icon] of BRANDS) {
    if (domains.some((domain) => name === domain || name.endsWith("." + domain))) return icon;
  }
  return null;
}

export type LinkMark =
  | { kind: "brand"; icon: SimpleIcon }
  | { kind: "favicon"; src: string }
  | { kind: "generic" };

/// What draws before a link: the service's mark, else the site's favicon,
/// else a plain link glyph. The favicon here is the site's own `/favicon.ico`,
/// asked of the site rather than a lookup service, so no third party learns
/// which links the reader has. `LinkMark` tries an icon the site declared in
/// Carbon's browser before it, and the glyph where both fail.
export function linkMark(href: string | null | undefined): LinkMark {
  const url = safeLinkUrl(href);
  if (!url) return { kind: "generic" };
  const icon = brandOf(url.hostname);
  if (icon) return { kind: "brand", icon };
  return { kind: "favicon", src: `${url.origin}/favicon.ico` };
}
