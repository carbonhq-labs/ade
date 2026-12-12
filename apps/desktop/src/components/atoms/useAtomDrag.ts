import { useRef, useState, type RefObject } from "react";

import { changesOrder, favoritesFull, type AtomMove } from "./atomOrder";
import type { Atom } from "./types";

/// Pointer travel before a press becomes a drag, so a click stays a click.
const DEAD_ZONE = 4;
/// How near the list's top or bottom edge the pointer scrolls it, and how far a frame.
const EDGE = 28;
const SPEED = 8;

/// Marks the favorites grid and the list. Each holds its Atoms' buttons,
/// marked `data-atom-id`, in order.
export const ZONE_ATTR = "data-atom-zone";

export type DropLine = { x: number; y: number; width: number; height: number };

export type AtomDragTarget = {
  move: AtomMove;
  /// Where the indicator draws, in viewport pixels; null where the drop would
  /// change nothing, or the zone is empty and lights up whole instead.
  line: DropLine | null;
  /// The grid is full and this Atom is not in it.
  refused: boolean;
  /// The drop leaves the order as it is.
  noop: boolean;
};

export type AtomDrag = { atom: Atom; x: number; y: number; target: AtomDragTarget | null };

/// Drag to reorder across the favorites grid and the list, which
/// `useDragReorder` cannot do: it moves items along one axis of one list.
/// Pointer events for the same reason it gives — Tauri takes the native drag
/// for file drops. Nothing moves until the drop: an indicator marks where the
/// Atom will land and a ghost follows the pointer, so the grid never reflows
/// under it while it crosses from one side to the other.
export function useAtomDrag({ atoms, root, scroller, onDrop, onRefused }: {
  /// Every Atom in the server's order, for the cap and for telling a no-op.
  atoms: readonly Atom[];
  root: RefObject<HTMLElement | null>;
  scroller: RefObject<HTMLElement | null>;
  onDrop: (move: AtomMove) => void;
  onRefused: (atom: Atom) => void;
}) {
  const [drag, setDrag] = useState<AtomDrag | null>(null);
  const latest = useRef(atoms);
  latest.current = atoms;

  const start = (e: React.PointerEvent<HTMLElement>, atom: Atom) => {
    if (e.button !== 0 || e.ctrlKey) return;
    // A press in a portal (the row's open menu) bubbles here through React's tree.
    if (!e.currentTarget.contains(e.target as Node)) return;
    const el = e.currentTarget;
    const { pointerId, clientX: x0, clientY: y0 } = e;
    let live = false;
    let x = x0;
    let y = y0;
    let frame = 0;
    let target: AtomDragTarget | null = null;

    const update = () => {
      target = targetAt(root.current, x, y, atom, latest.current);
      document.body.classList.toggle("atom-drag-refused", !!target?.refused);
      setDrag({ atom, x, y, target });
    };

    // Keeps scrolling while the pointer rests near an edge, so an Atom can be
    // carried to a place out of view.
    const tick = () => {
      const box = scroller.current?.getBoundingClientRect();
      const v = !box ? 0 : y < box.top + EDGE ? -SPEED : y > box.bottom - EDGE ? SPEED : 0;
      if (v && scroller.current) {
        scroller.current.scrollTop += v;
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
        el.setPointerCapture(pointerId);
        document.body.classList.add("session-drag");
        frame = requestAnimationFrame(tick);
      }
      update();
    };

    const finish = (drop: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", escape, true);
      if (!live) return;
      cancelAnimationFrame(frame);
      if (el.hasPointerCapture(pointerId)) el.releasePointerCapture(pointerId);
      document.body.classList.remove("session-drag", "atom-drag-refused");
      // The click after a captured release would open the Atom just dropped.
      const swallow = (c: Event) => c.stopPropagation();
      el.addEventListener("click", swallow, { capture: true });
      setTimeout(() => el.removeEventListener("click", swallow, { capture: true }), 0);
      setDrag(null);
      const at = target;
      if (!drop || !at || at.noop) return;
      if (at.refused) onRefused(atom);
      else onDrop(at.move);
    };
    const up = (ev: PointerEvent) => ev.pointerId === pointerId && finish(true);
    const cancel = (ev: PointerEvent) => ev.pointerId === pointerId && finish(false);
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
  };

  return { drag, start };
}

/// The zone under the pointer, or the nearest one above or below it: the
/// gaps between the grid, the list and their rows are not dead space.
function zoneAt(root: HTMLElement, x: number, y: number): HTMLElement | null {
  const box = root.getBoundingClientRect();
  if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
  let best: HTMLElement | null = null;
  let distance = Infinity;
  for (const zone of root.querySelectorAll<HTMLElement>(`[${ZONE_ATTR}]`)) {
    const r = zone.getBoundingClientRect();
    const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    if (d < distance) {
      best = zone;
      distance = d;
    }
  }
  return best;
}

/// Where a drop at this point lands. The list reads top to bottom; the grid in
/// reading order, a tile's left half meaning in front of it.
export function targetAt(root: HTMLElement | null, x: number, y: number, atom: Atom, atoms: readonly Atom[]): AtomDragTarget | null {
  const zone = root && zoneAt(root, x, y);
  if (!zone) return null;
  const favorite = zone.getAttribute(ZONE_ATTR) === "favorites";
  const grid = favorite;
  const items = [...zone.querySelectorAll<HTMLElement>("[data-atom-id]")].filter((el) => el.dataset.atomId !== atom.id);
  const rects = items.map((el) => el.getBoundingClientRect());
  const i = rects.findIndex((r) => (grid ? y < r.top || (y < r.bottom && x < r.left + r.width / 2) : y < r.top + r.height / 2));
  const move: AtomMove = { id: atom.id, favorite, before: i < 0 ? null : items[i].dataset.atomId! };
  const refused = favorite && !atom.favorite && favoritesFull(atoms);
  const noop = !refused && !changesOrder(atoms, move);
  let line: DropLine | null = null;
  if (!refused && !noop && rects.length) {
    const r = rects[i < 0 ? rects.length - 1 : i];
    const after = i < 0;
    const z = zone.getBoundingClientRect();
    line = grid
      ? { x: (after ? r.right : r.left) - 1.5, y: r.top + 4, width: 3, height: r.height - 8 }
      : { x: z.left + 4, y: (after ? r.bottom : r.top) - 1.5, width: z.width - 8, height: 3 };
  }
  return { move, line, refused, noop };
}
