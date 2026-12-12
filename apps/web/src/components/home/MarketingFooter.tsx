import { LINKEDIN, REPO, X_PROFILE } from "@/lib/links";
import { FooterWordmark } from "./FooterWordmark";
import { NAV_LINKS } from "./SiteLinks";
import styles from "./marketing-footer.module.css";

// The homepage draws this same footer in static HTML (apple-style.html), so a change here goes there too.
const LINKS = [
  { label: "Home", href: "/" },
  ...NAV_LINKS,
  { label: "Font", href: "/font" },
];

const SOCIAL = [
  { label: "LinkedIn", href: LINKEDIN },
  { label: "X", href: X_PROFILE },
  { label: "GitHub", href: REPO },
];

export function MarketingFooter() {
  return (
    <footer id="footer" data-page-part="footer" className={styles.footer}>
      <div className={styles.top}>
        <div className={styles.social}>
          <h2>Build what’s next</h2>
          <nav className={styles.pills} aria-label="Social links">
            {SOCIAL.map(({ label, href }) => (
              <a key={href} href={href}>{label} <span aria-hidden="true">↗</span></a>
            ))}
          </nav>
        </div>
        <nav className={styles.links} aria-label="Footer">
          {LINKS.map(({ label, href }) => <a key={href} href={href}>{label}</a>)}
        </nav>
      </div>
      <div className={styles.mark}><FooterWordmark /></div>
      <div className={styles.bottom}>
        <span className={styles.legal}>
          ©{new Date().getFullYear()} — Carbon
          <a href="/llms.txt">llms.txt</a>
        </span>
        <span>build what&apos;s next</span>
        <span>Free and open source</span>
      </div>
    </footer>
  );
}
