import { useLayoutEffect } from "react";

import { setBrowserCut } from "@/lib/browser";

/// Keeps a surface that may land on the browser page cut out of it while
/// `open`, so it draws whole and the page stays live. Takes the element, not
/// a ref: a Radix portal mounts a render after `open` flips, so a ref read in
/// that commit is still empty. The popper is placed a moment after mount and
/// moves by restyling its wrapper, so that is watched as well as its size,
/// and an entrance animation moves it by transform, which neither observer
/// sees, so its end is watched too.
export function useBrowserCut(el: HTMLElement | null, open: boolean) {
  useLayoutEffect(() => {
    if (!el || !open) return;
    // Read at once rather than on a frame: the observers already run before
    // paint, and a frame never comes while the window is in the background.
    const report = () => {
      const r = el.getBoundingClientRect();
      const radius = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
      setBrowserCut(el, { x: r.left, y: r.top, width: r.width, height: r.height, radius });
    };
    report();
    const resize = new ResizeObserver(report);
    resize.observe(el);
    const moved = new MutationObserver(report);
    if (el.parentElement) moved.observe(el.parentElement, { attributes: true, attributeFilter: ["style"] });
    window.addEventListener("resize", report);
    el.addEventListener("animationend", report);
    return () => {
      resize.disconnect();
      moved.disconnect();
      window.removeEventListener("resize", report);
      el.removeEventListener("animationend", report);
      setBrowserCut(el, null);
    };
  }, [el, open]);
}
