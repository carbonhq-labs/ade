import { IS_MAC } from "@/lib/platform";

/// Whether the click being handled asked for a new tab: ⌘-click, or a
/// middle-click, which arrives here replayed as one. Read by the Atoms page's
/// navigation handlers in `App`, so every Atom row, Board item, card and link
/// that reaches them opens in a new tab the way a browser's link does, with
/// no prop threaded through.
///
/// Only a control marked with `OPENS_TAB` carries the intent. A middle-click
/// anywhere else is left alone, or it would press buttons like Run now that
/// have nothing to do with navigation.
///
/// Set in the window's capture phase, before React's root listener runs the
/// handlers, and cleared in its bubble phase, after them: a handler going
/// async reads it before its first `await`, since past that it sees none.


let pending = false;

/// Spread onto a control whose click moves the Atoms page somewhere.
export const OPENS_TAB = { "data-opens-tab": "" } as const;

const marked = (target: EventTarget | null) =>
  target instanceof Element ? target.closest("[data-opens-tab]") : null;

export function wantsNewTab(): boolean {
  return pending;
}

/// Test seam: the intent for one dispatch.
export function withNewTabIntent(run: () => void) {
  const before = pending;
  pending = true;
  try {
    run();
  } finally {
    pending = before;
  }
}

/// Starts listening, and answers how to stop.
export function installNewTabIntent(): () => void {
  if (typeof window === "undefined") return () => {};
  const note = (e: MouseEvent) => { pending = (IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !!marked(e.target); };
  const clear = () => { pending = false; };
  // A middle-click on a marked control replays as a ⌘-click, so it lands on
  // the handler a ⌘-click does. Bubble phase, so a handler claiming it first
  // (a tab's middle-click closes it) wins through preventDefault.
  const replay = (e: MouseEvent) => {
    const control = marked(e.target);
    if (e.button !== 1 || e.defaultPrevented || !control) return;
    if (control instanceof HTMLButtonElement && control.disabled) return;
    e.preventDefault();
    control.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: IS_MAC, ctrlKey: !IS_MAC, view: window }));
  };
  window.addEventListener("click", note, true);
  window.addEventListener("click", clear);
  window.addEventListener("auxclick", replay);
  return () => {
    window.removeEventListener("click", note, true);
    window.removeEventListener("click", clear);
    window.removeEventListener("auxclick", replay);
    pending = false;
  };
}
