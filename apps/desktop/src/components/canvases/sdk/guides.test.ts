import { expect, it } from "vitest";
import { alignments, distances, snapEdges, snapMove, union, type Rect } from "./guides";

const rect = (left: number, top: number, width: number, height: number): Rect => ({ left, top, right: left + width, bottom: top + height });
const target = rect(100, 100, 200, 100);

it("snaps a move to the nearest edge inside the threshold, one axis at a time", () => {
  // 3 short of the target's left edge, and nowhere near it vertically.
  const out = snapMove(rect(0, 400, 50, 50), [target], 97, 0, 6);
  expect(out).toMatchObject({ dx: 100, dy: 0 });
  expect(out.guides).toEqual([{ kind: "snap", x1: 100, y1: 100, x2: 100, y2: 450 }]);

  expect(snapMove(rect(0, 400, 50, 50), [target], 90, 0, 6)).toMatchObject({ dx: 90, dy: 0, guides: [] });
});

it("snaps centres as well as edges, and picks the smaller correction", () => {
  // The moved box's centre lands 2 from the target's centre line (200) and its left 4 from 175.
  expect(snapMove(rect(0, 0, 50, 50), [target], 173, 0, 6).dx).toBe(175);
  // Left edge 1 past the target's right edge, centre far from any line.
  expect(snapMove(rect(0, 0, 50, 50), [target], 301, 0, 6).dx).toBe(300);
});

it("draws one guide per shared line, spanning both boxes", () => {
  const moved = rect(100, 300, 200, 40);
  const lines = alignments(moved, [target]);
  // Same left, centre and right: three vertical guides, each from the target's top to the moved box's bottom.
  expect(lines).toHaveLength(3);
  expect(lines.map((l) => l.x1).sort((a, b) => a - b)).toEqual([100, 200, 300]);
  expect(lines.every((l) => l.y1 === 100 && l.y2 === 340)).toBe(true);
});

it("moves only the edges a resize handle drags", () => {
  const box = rect(98, 0, 100, 50);
  expect(snapEdges(box, "e", [target], 6)).toEqual({ left: 0, top: 0, right: 2, bottom: 0 });
  expect(snapEdges(box, "w", [target], 6)).toEqual({ left: 2, top: 0, right: 0, bottom: 0 });
  expect(snapEdges(box, "s", [target], 6)).toEqual({ left: 0, top: 0, right: 0, bottom: 0 });
});

it("measures to the inner edges of a box that holds the selection", () => {
  const lines = distances(rect(120, 110, 50, 20), target);
  expect(lines.map((l) => l.label)).toEqual(["20", "130", "10", "70"]);
});

it("measures the gap to a neighbour, on the axis where there is one", () => {
  const beside = distances(rect(340, 120, 40, 40), target);
  expect(beside).toHaveLength(1);
  expect(beside[0]).toMatchObject({ label: "40", x1: 300, x2: 340, y1: 140, y2: 140 });

  const diagonal = distances(rect(340, 260, 40, 40), target);
  expect(diagonal.map((l) => l.label)).toEqual(["40", "60"]);
  expect(distances(rect(150, 120, 40, 40), rect(160, 130, 100, 100))).toEqual([]);
});

it("unions rectangles and answers nothing for none", () => {
  expect(union([rect(0, 0, 10, 10), rect(50, 20, 10, 10)])).toEqual({ left: 0, top: 0, right: 60, bottom: 30 });
  expect(union([])).toBeUndefined();
});
