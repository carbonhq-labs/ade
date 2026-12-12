import { anchor, length, snap, sub } from "./vectorEdit";
import type { PathPoint, Point } from "./vectorPath";

export function placeAnchor(points: PathPoint[], pointer: Point, zoom: number, shift: boolean) {
  const first = points[0],
    last = points.at(-1);
  if (points.length > 1 && length(sub(first, pointer)) * zoom <= 8) return { index: 0, closing: true };
  points.push(anchor(shift && last ? snap(last, pointer) : pointer));
  return { index: points.length - 1, closing: false };
}

export function shapeAnchor(point: PathPoint, pointer: Point, shift: boolean, independent: boolean) {
  point.out = shift ? snap(point, pointer) : { x: pointer.x, y: pointer.y };
  if (!independent) point.in = sub(point, sub(point.out, point));
}
