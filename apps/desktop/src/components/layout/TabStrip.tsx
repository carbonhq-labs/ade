import { createContext, useContext, useLayoutEffect, useRef, type ReactNode, type Ref } from "react";

import { cn } from "@/lib/utils";

const InStrip = createContext(false);

/// Whether a tab sits in a titlebar strip, and so draws as a browser's tab.
export const useInStrip = () => useContext(InStrip);

/// How long the lit shape takes to flow from one tab to the next.
const MORPH_MS = 320;
const MORPH_STEPS = 16;

/// Eases out past its end and back, by `over` of the trip.
const overshoot = (t: number, over: number) => {
  const c = over * 10;
  return 1 + (c + 1) * (t - 1) ** 3 + c * (t - 1) ** 2;
};

/// The lit shape's trip as water would make it: the leading edge runs ahead
/// and a little past, the trailing edge lets go late and catches up, and the
/// shape flattens as it stretches. Sampled, since no single easing curve can
/// move two edges apart; `left`, `width` and the squash are interpolated
/// linearly between samples. `left` is from the row's own left.
function waterFrames(a: { left: number; width: number }, b: { left: number; width: number }): Keyframe[] {
  const right = b.left > a.left;
  const edge = (box: typeof a) => (right ? [box.left, box.left + box.width] : [box.left + box.width, box.left]);
  const [trailA, leadA] = edge(a);
  const [trailB, leadB] = edge(b);
  return Array.from({ length: MORPH_STEPS + 1 }, (_, i) => {
    const t = i / MORPH_STEPS;
    const lead = leadA + (leadB - leadA) * overshoot(Math.min(1, t / 0.7), 0.08);
    const trail = trailA + (trailB - trailA) * overshoot(Math.max(0, (t - 0.2) / 0.8), 0.04);
    const left = Math.min(lead, trail);
    const width = Math.max(lead, trail) - left;
    const squash = 1 - 0.07 * Math.sin(Math.PI * t);
    return { offset: t, left: `${left}px`, width: `${width}px`, transform: `scaleY(${squash})` };
  });
}

/// A titlebar row of tabs, lined up with the sheet below it. Every `ItemTab`
/// inside draws as a browser tab (`tab-strip` in App.css); the same tab
/// elsewhere, as in the terminal pane, keeps its pill.
///
/// The row starts 10px before its first tab, padded back, so the lit tab's
/// left flare is not clipped. That strip can reach over the sidebar toggle,
/// so the row passes pointers through and only its children take them.
const aligned = (alignX: number) => `max(-10px, calc(${alignX}px - 10px - var(--tabs-lead)))`;

export default function TabStrip({
  listRef,
  visible = true,
  alignX = 0,
  railInset = false,
  bare = false,
  label,
  children,
}: {
  listRef?: Ref<HTMLDivElement>;
  visible?: boolean;
  /// Where the first tab starts, from the header's left; 0 follows the
  /// header's own flow. Worked out in CSS from `--tabs-lead`, never measured:
  /// a layout read per render forced a full layout on every session switch.
  alignX?: number;
  /// Snap to the rail's edge when the main rail is narrow (`--view-tabs-inset`).
  /// The view strip alone does, as before this row was shared.
  railInset?: boolean;
  /// A plain row of pill tabs inside the sheet rather than a titlebar strip:
  /// the session's own tabs over an Atom task tab, under the conversation strip.
  bare?: boolean;
  label?: string;
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement | null>(null);
  const setList = (el: HTMLDivElement | null) => {
    list.current = el;
    if (typeof listRef === "function") listRef(el);
    else if (listRef) (listRef as { current: HTMLDivElement | null }).current = el;
  };
  const ghost = useRef<HTMLSpanElement>(null);
  const lit = useRef<HTMLElement | null>(null);
  const morph = useRef<{ anim: Animation; target: HTMLElement } | null>(null);

  // The lit tab's shape glides from the tab left to the one picked. A stand-in
  // makes the trip and hands over on arrival, so at rest every tab still draws
  // its own lit state and a drag or a resize needs nothing
  // from here. Every render queries the row, which costs no layout; geometry
  // is read only on a change.
  useLayoutEffect(() => {
    const box = list.current;
    const shape = ghost.current;
    if (!box || !shape) return;
    const now = box.querySelector<HTMLElement>(":scope > [data-lit]:not(.tab-ghost)");
    const before = lit.current;
    lit.current = now;
    // A tab taken in hand mid-trip leaves the slot the shape is flying to.
    if (box.querySelector("[data-held]")) {
      settle();
      return;
    }
    if (!now || !before || now === before) return;
    const running = morph.current;
    // From wherever the shape is mid-trip, or the tab left; one closed has
    // nowhere to come from.
    const from = running ? shape : before.isConnected ? before : null;
    if (!from || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      settle();
      return;
    }
    const row = box.getBoundingClientRect();
    const a = from.getBoundingClientRect();
    const b = now.getBoundingClientRect();
    // A hidden strip lays out to nothing.
    if (!a.width || !b.width) {
      settle();
      return;
    }
    settle();
    now.setAttribute("data-morphing", "");
    shape.setAttribute("data-on", "");
    const anim = shape.animate(
      // The row clips but can still be scrolled, by focus landing on a clipped
      // tab; `left` is laid out in the scrolled content.
      waterFrames(
        { left: a.left - row.left + box.scrollLeft, width: a.width },
        { left: b.left - row.left + box.scrollLeft, width: b.width },
      ),
      { duration: MORPH_MS, easing: "linear", fill: "forwards" },
    );
    morph.current = { anim, target: now };
    anim.onfinish = () => {
      if (morph.current?.anim === anim) settle();
    };

    /// Ends any trip under way: the tab it was heading for draws itself again.
    function settle() {
      const trip = morph.current;
      if (!trip) return;
      morph.current = null;
      trip.target.removeAttribute("data-morphing");
      shape!.removeAttribute("data-on");
      trip.anim.cancel();
    }
  });

  if (bare) {
    return (
      <div ref={setList} role="tablist" aria-label={label}
        className={cn("relative min-w-0 flex-1 items-center gap-0.5 overflow-hidden", visible ? "flex" : "hidden")}>
        {children}
      </div>
    );
  }

  return (
    // Clips rather than scrolls: past every tab's icon floor there is nothing
    // left to give, and a scrolling row hides tabs the reader cannot see.
    <div
      ref={setList}
      role="tablist"
      aria-label={label}
      className={cn(
        "pointer-events-none relative -mr-1 min-w-0 flex-1 items-center gap-0.5 self-stretch overflow-hidden pr-1 pl-2.5 *:pointer-events-auto",
        visible ? "flex" : "hidden",
      )}
      style={{
        marginLeft:
          alignX > 0
            ? railInset
              ? `var(--view-tabs-inset, ${aligned(alignX)})`
              : aligned(alignX)
            : "-10px",
      }}
    >
      <InStrip.Provider value>{children}</InStrip.Provider>
      {/* Last: the drag hook reads the row's first children as its items. */}
      <span ref={ghost} aria-hidden data-lit="" className="tab-strip tab-ghost" />
    </div>
  );
}
