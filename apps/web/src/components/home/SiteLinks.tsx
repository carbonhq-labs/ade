export type SitePage = "changelog" | "roadmap" | "showcase";

/// The nav's links, also read by the footer. The homepage draws them in static
/// HTML (apple-style.html: nav, phone menu and footer), so a change here goes there too.
export const NAV_LINKS: { label: string; href: string; page?: SitePage }[] = [
  { label: "Docs", href: "/docs" },
  { label: "Changelog", href: "/changelog", page: "changelog" },
  { label: "Roadmap", href: "/roadmap", page: "roadmap" },
  { label: "Showcase", href: "/showcase", page: "showcase" },
];

export function SiteLinks({ currentPage }: { currentPage?: SitePage } = {}) {
  return NAV_LINKS.map(({ label, href, page }) => (
    <a key={href} href={href} aria-current={page && page === currentPage ? "page" : undefined}>{label}</a>
  ));
}
