/** A rectangle on the page, in canvas units. */
export type Rect = { left: number; top: number; right: number; bottom: number };
/** A line drawn over the board. `label` turns it into a measurement. */
export type Line = { kind: "snap" | "measure" | "insert"; x1: number; y1: number; x2: number; y2: number; label?: string };

export const shift = (r: Rect, dx: number, dy: number): Rect => ({
  left: r.left + dx,
  top: r.top + dy,
  right: r.right + dx,
  bottom: r.bottom + dy,
});

export const union = (rects: Rect[]): Rect | undefined =>
  rects.length
    ? {
        left: Math.min(...rects.map((r) => r.left)),
        top: Math.min(...rects.map((r) => r.top)),
        right: Math.max(...rects.map((r) => r.right)),
        bottom: Math.max(...rects.map((r) => r.bottom)),
      }
    : undefined;

const xs = (r: Rect) => [r.left, (r.left + r.right) / 2, r.right];
const ys = (r: Rect) => [r.top, (r.top + r.bottom) / 2, r.bottom];

/** The smallest correction, within `threshold`, that lands one of `edges` on one of `lines`. */
function nearest(edges: number[], lines: number[], threshold: number) {
  let best: number | undefined;
  for (const line of lines)
    for (const edge of edges) {
      const d = line - edge;
      if (Math.abs(d) <= threshold && (best === undefined || Math.abs(d) < Math.abs(best))) best = d;
    }
  return best;
}

/**
 * Lines through every edge and centre `moved` now shares with a target, each spanning both
 * boxes — what Figma draws once a drag has snapped.
 */
export function alignments(moved: Rect, targets: Rect[]): Line[] {
  const vertical = new Map<number, [number, number]>();
  const horizontal = new Map<number, [number, number]>();
  const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
  const grow = (map: Map<number, [number, number]>, at: number, from: number, to: number) => {
    const key = Math.round(at * 2) / 2;
    const span = map.get(key);
    map.set(key, span ? [Math.min(span[0], from), Math.max(span[1], to)] : [from, to]);
  };
  for (const t of targets) {
    for (const x of xs(moved))
      if (xs(t).some((tx) => near(tx, x))) grow(vertical, x, Math.min(moved.top, t.top), Math.max(moved.bottom, t.bottom));
    for (const y of ys(moved))
      if (ys(t).some((ty) => near(ty, y))) grow(horizontal, y, Math.min(moved.left, t.left), Math.max(moved.right, t.right));
  }
  return [
    ...[...vertical].map(([x, [y1, y2]]) => ({ kind: "snap" as const, x1: x, y1, x2: x, y2 })),
    ...[...horizontal].map(([y, [x1, x2]]) => ({ kind: "snap" as const, x1, y1: y, x2, y2: y })),
  ];
}

/** Snaps a move: the offset that lands the moved box's edges or centre on a target's, and the guides it shares. */
export function snapMove(moving: Rect, targets: Rect[], dx: number, dy: number, threshold: number) {
  const at = shift(moving, dx, dy);
  const ex = nearest(xs(at), targets.flatMap(xs), threshold);
  const ey = nearest(ys(at), targets.flatMap(ys), threshold);
  const sdx = dx + (ex ?? 0),
    sdy = dy + (ey ?? 0);
  return { dx: sdx, dy: sdy, guides: alignments(shift(moving, sdx, sdy), targets) };
}

/**
 * Snaps a resize: only the edges the handle drags may move, each to the nearest target line.
 * Returns how far each of the four edges shifts.
 */
export function snapEdges(box: Rect, handle: string, targets: Rect[], threshold: number) {
  const lx = targets.flatMap(xs),
    ly = targets.flatMap(ys);
  const d = { left: 0, top: 0, right: 0, bottom: 0 };
  if (handle.includes("w")) d.left = nearest([box.left], lx, threshold) ?? 0;
  if (handle.includes("e")) d.right = nearest([box.right], lx, threshold) ?? 0;
  if (handle.includes("n")) d.top = nearest([box.top], ly, threshold) ?? 0;
  if (handle.includes("s")) d.bottom = nearest([box.bottom], ly, threshold) ?? 0;
  return d;
}

const label = (n: number) => String(Math.round(n * 100) / 100);

/**
 * The red distances ⌥ shows from the selection to the hovered layer: to its inner edges when
 * it holds the selection, otherwise across the gap on each axis where one exists.
 */
export function distances(s: Rect, h: Rect): Line[] {
  const lines: Line[] = [];
  const cx = (s.left + s.right) / 2,
    cy = (s.top + s.bottom) / 2;
  const add = (x1: number, y1: number, x2: number, y2: number) => {
    const length = Math.abs(x2 - x1) + Math.abs(y2 - y1);
    if (length >= 0.5) lines.push({ kind: "measure", x1, y1, x2, y2, label: label(length) });
  };
  const holds = h.left <= s.left && h.right >= s.right && h.top <= s.top && h.bottom >= s.bottom;
  if (holds) {
    add(h.left, cy, s.left, cy);
    add(s.right, cy, h.right, cy);
    add(cx, h.top, cx, s.top);
    add(cx, s.bottom, cx, h.bottom);
    return lines;
  }
  const overlapY = Math.max(s.top, h.top) < Math.min(s.bottom, h.bottom);
  const overlapX = Math.max(s.left, h.left) < Math.min(s.right, h.right);
  const y = overlapY ? (Math.max(s.top, h.top) + Math.min(s.bottom, h.bottom)) / 2 : cy;
  const x = overlapX ? (Math.max(s.left, h.left) + Math.min(s.right, h.right)) / 2 : cx;
  if (s.right <= h.left) add(s.right, y, h.left, y);
  else if (h.right <= s.left) add(h.right, y, s.left, y);
  if (s.bottom <= h.top) add(x, s.bottom, x, h.top);
  else if (h.bottom <= s.top) add(x, h.bottom, x, s.top);
  return lines;
}
