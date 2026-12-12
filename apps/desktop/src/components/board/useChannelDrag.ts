import { useEffect, useRef, useState, type RefObject } from "react";

import { changesChannelOrder, type ChannelMove } from "@/lib/board/channelOrder";
import type { BoardChannel } from "@/lib/board/types";

/// Pointer travel before a press becomes a drag, so a click stays a click.
const DEAD_ZONE = 4;
/// How near the scroller's top or bottom edge the pointer scrolls it, and how far a frame.
const EDGE = 28;
const SPEED = 8;
/// How far past the list's top or bottom a drop still lands at that end.
const SLACK = 24;

/// Marks a channel row inside the list; the value is the channel's path.
export const CHANNEL_ATTR = "data-channel-path";

export type ChannelDropLine = { x: number; y: number; width: number };

export type ChannelDragTarget = {
  move: ChannelMove;
  /// Where the indicator draws, in viewport pixels; null where the drop changes nothing.
  line: ChannelDropLine | null;
};

export type ChannelDrag = { path: string; x: number; y: number; target: ChannelDragTarget | null };

/// Drag to reorder the Board's Channels section, the way `useAtomDrag` moves
/// Atoms: nothing moves until the drop, a line marks where the channel lands
/// and a ghost follows the pointer. Pointer events, since Tauri takes the
/// native drag for file drops.
export function useChannelDrag({ channels, list, onDrop }: {
  /// The whole overview list, in its order, for telling a no-op.
  channels: readonly BoardChannel[];
  /// Holds the rows, marked `CHANNEL_ATTR`, in order.
  list: RefObject<HTMLElement | null>;
  onDrop: (move: ChannelMove) => void;
}) {
  const [drag, setDrag] = useState<ChannelDrag | null>(null);
  const latest = useRef(channels);
  latest.current = channels;
  // The drop goes to this render's handler, which judges the move against the
  // order on screen now, not the one when the press began.
  const drop = useRef(onDrop);
  drop.current = onDrop;
  // Cancels the gesture in progress; an unmount mid-drag must not leave the
  // window listeners, the body's drag class or a ghost behind.
  const abort = useRef<(() => void) | null>(null);
  useEffect(() => () => abort.current?.(), []);

  const start = (e: React.PointerEvent<HTMLElement>, path: string) => {
    if (e.button !== 0 || e.ctrlKey) return;
    // A press in a portal (the row's open menu) bubbles here through React's tree.
    if (!e.currentTarget.contains(e.target as Node)) return;
    const el = e.currentTarget;
    const scroller = scrollParent(el);
    const { pointerId, clientX: x0, clientY: y0 } = e;
    let live = false;
    let x = x0;
    let y = y0;
    let frame = 0;
    let target: ChannelDragTarget | null = null;

    const update = () => {
      target = channelTargetAt(list.current, x, y, path, latest.current);
      setDrag({ path, x, y, target });
    };

    // Keeps scrolling while the pointer rests near an edge, so a channel can
    // be carried to a place out of view.
    const tick = () => {
      const box = scroller?.getBoundingClientRect();
      const v = !box ? 0 : y < box.top + EDGE ? -SPEED : y > box.bottom - EDGE ? SPEED : 0;
      if (v && scroller) {
        scroller.scrollTop += v;
        update();
      }
      frame = requestAnimationFrame(tick);
    };

    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      x = ev.clientX;
      y = ev.clientY;
      if (!live) {
        if (Math.hypot(x - x0, y - y0) < DEAD_ZONE) return;
        live = true;
        el.setPointerCapture?.(pointerId);
        document.body.classList.add("session-drag");
        frame = requestAnimationFrame(tick);
      }
      update();
    };

    /// `released`: the button is already up. Escape and a lost capture end the
    /// drag with it still down.
    const finish = (dropped: boolean, released = dropped) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      el.removeEventListener("lostpointercapture", lost);
      abort.current = null;
      if (!live) return;
      cancelAnimationFrame(frame);
      if (el.hasPointerCapture?.(pointerId)) el.releasePointerCapture(pointerId);
      document.body.classList.remove("session-drag");
      // The click after the release would open the channel just carried, so it
      // is swallowed until that release, however long the button stays down
      // after an Escape. A new press means the release never came.
      const swallow = (c: Event) => c.stopPropagation();
      el.addEventListener("click", swallow, { capture: true });
      const stop = () => el.removeEventListener("click", swallow, { capture: true });
      if (released) setTimeout(stop, 0);
      else {
        const end = (ev: PointerEvent) => {
          if (ev.type !== "pointerdown" && ev.pointerId !== pointerId) return;
          for (const type of ["pointerup", "pointercancel", "pointerdown"] as const) window.removeEventListener(type, end, true);
          if (ev.type === "pointerdown") stop();
          else setTimeout(stop, 0);
        };
        for (const type of ["pointerup", "pointercancel", "pointerdown"] as const) window.addEventListener(type, end, true);
      }
      setDrag(null);
      if (dropped && target?.line) drop.current(target.move);
    };
    // Judged where the button comes up, not at the last move: a release
    // outside the list drops nothing, however good the place before it.
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      if (live) target = channelTargetAt(list.current, ev.clientX, ev.clientY, path, latest.current);
      finish(true);
    };
    // The capture taken away (the window losing focus, the row unmounting)
    // ends the gesture with no drop. Our own release in `finish` comes after
    // this listener is removed.
    const lost = () => finish(false);
    const cancel = (ev: PointerEvent) => ev.pointerId === pointerId && finish(false, true);
    const escape = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !live) return;
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
    };

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", escape, true);
    el.addEventListener("lostpointercapture", lost);
    abort.current = () => finish(false);
  };

  return { drag, start };
}

/// Where a drop at this point lands: in front of the first row whose middle is
/// below the pointer, or last. Null off the list sideways or well past its ends.
export function channelTargetAt(list: HTMLElement | null, x: number, y: number, path: string, channels: readonly BoardChannel[]): ChannelDragTarget | null {
  if (!list) return null;
  const box = list.getBoundingClientRect();
  if (x < box.left || x > box.right || y < box.top - SLACK || y > box.bottom + SLACK) return null;
  const rows = [...list.querySelectorAll<HTMLElement>(`[${CHANNEL_ATTR}]`)].filter((el) => el.getAttribute(CHANNEL_ATTR) !== path);
  const rects = rows.map((el) => el.getBoundingClientRect());
  const i = rects.findIndex((r) => y < r.top + r.height / 2);
  const move: ChannelMove = { path, before: i < 0 ? null : rows[i].getAttribute(CHANNEL_ATTR) };
  if (!rects.length || !changesChannelOrder(channels, move)) return { move, line: null };
  const r = rects[i < 0 ? rects.length - 1 : i];
  return { move, line: { x: box.left + 4, y: (i < 0 ? r.bottom : r.top) - 1, width: box.width - 8 } };
}

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === "auto" || overflowY === "scroll") return p;
  }
  return null;
}
