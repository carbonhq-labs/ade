"use client";

import Image from "next/image";
import { useEffect, useId, useRef, useState } from "react";
import { AppleGlyph } from "@/components/AppleGlyph";
import { DownloadButton } from "@/components/DownloadButton";
import { SiteLinks, type SitePage } from "./SiteLinks";
import styles from "./marketing-nav.module.css";

const WORDMARK = "/design-proposals/carbon-for-designers/wordmark.svg";

function MenuIcon() {
  return <span className={styles.icon} aria-hidden="true"><i /><i /><i /></span>;
}

/// The site's top bar, transparent over the same progressive blur the homepage
/// draws under its nav, so every page's edge reads alike. Over the white footer
/// it takes the light look, as the homepage's nav does. At 760px and below the
/// links fold into a full-screen menu, the homepage's phone menu (apple-style.html).
/// `tone="light"` is for a page that is light whatever the scheme and has no
/// footer to switch over.
export function MarketingNav({ currentPage, tone }: { currentPage?: SitePage; tone?: "light" }) {
  const header = useRef<HTMLElement>(null);
  const menu = useRef<HTMLDialogElement>(null);
  const menuId = useId();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const nav = header.current;
    const footer = document.getElementById("footer");
    if (!nav || !footer) return;
    const tone = () => {
      nav.dataset.tone = footer.getBoundingClientRect().top <= nav.offsetHeight ? "light" : "dark";
    };
    tone();
    addEventListener("scroll", tone, { passive: true });
    addEventListener("resize", tone);
    return () => {
      removeEventListener("scroll", tone);
      removeEventListener("resize", tone);
    };
  }, []);

  useEffect(() => {
    const wide = matchMedia("(min-width: 761px)");
    const close = () => { if (wide.matches) menu.current?.close(); };
    wide.addEventListener("change", close);
    return () => wide.removeEventListener("change", close);
  }, []);

  const wordmark = (
    <a href="/" aria-label="Carbon home" className="flex min-h-11 items-center justify-self-start">
      <Image src={WORDMARK} width={1320} height={240} alt="" className="h-[22px] w-auto invert light:invert-0 group-data-[tone=light]:invert-0" />
    </a>
  );

  return (
    <header ref={header} data-tone={tone} className="group sticky top-0 z-50 grid h-[68px] grid-cols-[1fr_auto_1fr] items-center px-[clamp(20px,3vw,40px)] text-[#f2f2ef] max-[760px]:h-[60px] max-[760px]:grid-cols-[1fr_auto] max-[760px]:pr-2.5 light:text-[#0e0e0e] data-[tone=light]:text-[#0e0e0e]">
      <div aria-hidden="true" className={`${styles.edge} bg-linear-to-b from-black/55 to-black/0 light:from-white/55 light:to-white/0 group-data-[tone=light]:from-white/55 group-data-[tone=light]:to-white/0`}>
        <i /><i /><i />
      </div>
      {wordmark}
      <nav aria-label="Main" className="flex gap-7 text-[15px] max-[760px]:hidden [&>a]:flex [&>a]:min-h-11 [&>a]:items-center [&>a]:opacity-70 [&>a]:transition-opacity [&>a:hover]:opacity-100 [&>a[aria-current=page]]:opacity-100">
        <SiteLinks currentPage={currentPage} />
      </nav>
      <a href="/download" className="inline-flex h-10 items-center justify-self-end gap-2 rounded-full bg-[#f2f2ef] px-[18px] text-[15px] leading-none font-medium text-[#0e0e0e] max-[760px]:hidden light:bg-[#0e0e0e] light:text-white group-data-[tone=light]:bg-[#0e0e0e] group-data-[tone=light]:text-white">
        <AppleGlyph className="size-4 shrink-0" />
        Download
      </a>
      <button
        type="button" aria-label="Open menu" aria-haspopup="dialog" aria-controls={menuId} aria-expanded={open}
        className={`${styles.toggle} justify-self-end`}
        onClick={() => { menu.current?.showModal(); setOpen(true); }}
      >
        <MenuIcon />
      </button>
      <dialog
        id={menuId} ref={menu} aria-label="Site menu" className={`${styles.menu} bg-[#121212] text-[#f2f2ef] light:bg-white light:text-[#0c0c0d] group-data-[tone=light]:bg-white group-data-[tone=light]:text-[#0c0c0d]`}
        onClose={() => setOpen(false)}
        onClick={(event) => { if ((event.target as Element).closest("a")) menu.current?.close(); }}
      >
        <div className={styles.layout}>
          <div className={styles.head}>
            {wordmark}
            <button autoFocus type="button" aria-label="Close menu" className={styles.toggle} onClick={() => menu.current?.close()}>
              <MenuIcon />
            </button>
          </div>
          <nav aria-label="Main" className={styles.links}>
            <SiteLinks currentPage={currentPage} />
          </nav>
          <DownloadButton from="nav" className={`${styles.download} bg-[#f2f2ef] text-[#0c0c0d] light:bg-[#0c0c0d] light:text-white group-data-[tone=light]:bg-[#0c0c0d] group-data-[tone=light]:text-white`} />
        </div>
      </dialog>
    </header>
  );
}
