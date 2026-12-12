import { expect, it } from "vitest";
import { placeAnchor, shapeAnchor } from "./penTool";
import type { PathPoint } from "./vectorPath";
it("snaps clicks and closes within a screen-space radius", () => {
  const points: PathPoint[] = [];
  placeAnchor(points, { x: 10, y: 10 }, 2, false);
  placeAnchor(points, { x: 30, y: 12 }, 2, true);
  expect(points[1].y).toBe(10);
  expect(placeAnchor(points, { x: 13, y: 10 }, 2, false).closing).toBe(true);
  expect(points.length).toBe(2);
});
it("mirrors smooth handles until Alt moves only the outgoing handle", () => {
  const p: PathPoint = { x: 10, y: 10, in: null, out: null };
  shapeAnchor(p, { x: 15, y: 15 }, false, false);
  shapeAnchor(p, { x: 20, y: 12 }, true, true);
  expect(p.in).toEqual({ x: 5, y: 5 });
  expect(p.out?.y).toBe(10);
});
