import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

/// How long the pointer rests on a row before the first card opens.
export const CARD_OPEN_DELAY = 300;
/// How long after a card closes the next one still opens at once, which is
/// what carries the pointer from row to row without waiting again.
const WARM_MS = 400;
/// How long the pointer may rest inside the triangle before the row under it
/// takes over, so a pointer that stopped on its way is not ignored.
const AIM_REST_MS = 300;
/// How far the triangle's tip sits behind the exit point, so a pointer that
/// wobbles back a pixel on leaving still counts as heading for the card.
const AIM_SLACK = 4;

type Point = { x: number; y: number };

type Aim = {
  owner: () => void;
  trigger: HTMLElement;
  card: HTMLElement;
  apex: Point;
  timer: number;
  /// The row entered on the way, opened if the aim ends short of the card.
  pending: (() => void) | null;
};

// Module state, since every sidebar row's card takes part in one warm run.
let closeShown: (() => void) | null = null;
let lastClosed = 0;
let aim: Aim | null = null;

function contains(r: DOMRect, p: Point) {
  return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom;
}

/// The triangle from the apex to the card's edge facing it.
function inTriangle(p: Point, apex: Point, r: DOMRect) {
  const a = { ...apex };
  let b: Point;
  let c: Point;
  if (apex.x <= r.left) [a.x, b, c] = [a.x - AIM_SLACK, { x: r.left, y: r.top }, { x: r.left, y: r.bottom }];
  else if (apex.x >= r.right) [a.x, b, c] = [a.x + AIM_SLACK, { x: r.right, y: r.top }, { x: r.right, y: r.bottom }];
  else if (apex.y <= r.top) [a.y, b, c] = [a.y - AIM_SLACK, { x: r.left, y: r.top }, { x: r.right, y: r.top }];
  else [a.y, b, c] = [a.y + AIM_SLACK, { x: r.left, y: r.bottom }, { x: r.right, y: r.bottom }];
  const side = (u: Point, v: Point) => (v.x - u.x) * (p.y - u.y) - (v.y - u.y) * (p.x - u.x);
  const [d1, d2, d3] = [side(a, b), side(b, c), side(c, a)];
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}

function stopAim() {
  if (!aim) return;
  window.clearTimeout(aim.timer);
  document.removeEventListener("pointermove", onAimMove, true);
  document.removeEventListener("pointerdown", onAimDown, true);
  aim = null;
}

/// Ends the aim short of the card: its card closes and the row the pointer
/// is on, if any, opens in its place.
function releaseAim() {
  const a = aim;
  if (!a) return;
  stopAim();
  a.owner();
  a.pending?.();
}

function armAim() {
  if (!aim) return;
  window.clearTimeout(aim.timer);
  aim.timer = window.setTimeout(releaseAim, AIM_REST_MS);
}

function onAimMove(e: PointerEvent) {
  if (!aim) return;
  const p = { x: e.clientX, y: e.clientY };
  const card = aim.card.getBoundingClientRect();
  // Back on its row or onto the card: Radix tracks the pointer from here.
  if (contains(card, p) || contains(aim.trigger.getBoundingClientRect(), p)) return stopAim();
  if (inTriangle(p, aim.apex, card)) armAim();
  else releaseAim();
}

function onAimDown() {
  const a = aim;
  stopAim();
  a?.owner();
}

/// Open state for a sidebar hover card, handed to a Radix `HoverCard.Root`
/// whose own `openDelay` is 0. The first card waits for the pointer to rest;
/// once one is up, moving onto another chat or project swaps the card at once,
/// and the one left behind closes then rather than after its close delay.
///
/// Leaving a row whose card is open starts a safe triangle from the exit point
/// to the card's near edge. While the pointer moves inside it the card stays
/// and rows crossed on the way wait, so a diagonal path to the card works.
///
/// `onTriggerLeave` must run on the trigger's pointer leave and `cardRef` sit
/// on the content. Radix reports a close only while its `open` prop is true,
/// so a leave during the open delay never reaches `onOpenChange`.
export function useWarmHoverCard() {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const cardRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    setOpen(false);
  }, []);
  const show = useCallback(() => setOpen(true), []);

  useEffect(() => {
    if (!open) return;
    if (closeShown && closeShown !== close) closeShown();
    closeShown = close;
    return () => {
      if (closeShown === close) closeShown = null;
      if (aim?.owner === close) stopAim();
      lastClosed = Date.now();
    };
  }, [open, close]);

  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      if (aim?.pending === show) aim.pending = null;
    },
    [show],
  );

  const onOpenChange = useCallback(
    (next: boolean) => {
      window.clearTimeout(timer.current);
      if (!next) {
        // Radix's close delay ran out mid-aim; the aim decides instead.
        if (aim?.owner === close) return;
        return setOpen(false);
      }
      if (aim && aim.owner !== close) {
        aim.pending = show;
        return;
      }
      if (closeShown || Date.now() - lastClosed < WARM_MS) setOpen(true);
      else timer.current = window.setTimeout(show, CARD_OPEN_DELAY);
    },
    [close, show],
  );

  const onTriggerLeave = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      window.clearTimeout(timer.current);
      if (aim?.pending === show) aim.pending = null;
      const card = cardRef.current;
      if (!open || !card || e.pointerType === "touch") return;
      stopAim();
      // A leave event carries where the pointer is now, which a fast move puts
      // well past the row; the tip belongs on the edge it crossed.
      const row = e.currentTarget.getBoundingClientRect();
      aim = {
        owner: close,
        trigger: e.currentTarget,
        card,
        apex: {
          x: Math.min(Math.max(e.clientX, row.left), row.right),
          y: Math.min(Math.max(e.clientY, row.top), row.bottom),
        },
        timer: 0,
        pending: null,
      };
      document.addEventListener("pointermove", onAimMove, true);
      document.addEventListener("pointerdown", onAimDown, true);
      armAim();
    },
    [open, close, show],
  );

  return { open, onOpenChange, onTriggerLeave, cardRef };
}
