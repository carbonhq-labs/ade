import { expect, it } from "vitest";
import {
  normalizePath,
  parsePath,
  serializePath,
  pathBounds,
  rebasePath,
  resizePath,
  transformPath,
} from "./vectorPath.js";

it.each([
  ["m1,2 3-1h4v5z", "M1 2 L4 1 L8 1 L8 6 Z"],
  ["M0 0q3 6 6 0t6 0", "M0 0 C2 4 4 4 6 0 C8 -4 10 -4 12 0"],
  ["M0 0c1 1 2 3 4 5s2 1 4 2", "M0 0 C1 1 2 3 4 5 C6 7 6 6 8 7"],
  ["M1 0A1 1 0 011 2", "M1 0 C1.552 0 2 0.448 2 1 C2 1.552 1.552 2 1 2"],
  ["M.0001 1.2300z m1 0", "M0 1.23 Z M1 1.23"],
])("normalizes %s", (source, d) => {
  expect(normalizePath(source)).toBe(d);
  expect(serializePath(parsePath(d))).toBe(d);
});
it.each(["L0 0", "M1", "M0,,2", "M0 0,", "M0 0 A4 4 0 2 0 5 5", "M0 0 X1 2"])("rejects %s", (d) =>
  expect(() => normalizePath(d)).toThrow(),
);
it("uses cubic extrema and preserves position when rebasing", () => {
  const d = "M2 4 C2 12 10 12 10 4";
  expect(pathBounds(d)).toEqual({ x: 2, y: 4, w: 8, h: 6 });
  const box = rebasePath(d);
  expect(box.d).toBe("M0 0 C0 8 8 8 8 0");
  expect(resizePath({ ...box, fillRule: "evenodd" }, 16, 3).d).toBe("M0 0 C0 4 16 4 16 0");
  expect(transformPath(box.d, [1, 0, 0, 1, box.x, box.y])).toBe(d);
});

it("keeps the incoming closing handle on the first anchor", () => {
  const d = "M0 0 L12 0 C12 8 0 8 0 0 Z";
  const paths = parsePath(d);
  expect(paths[0].points).toHaveLength(2);
  expect(paths[0].points[0].in).toEqual({ x: 0, y: 8 });
  expect(serializePath(paths)).toBe(d);
  expect(pathBounds(d)).toEqual({ x: 0, y: 0, w: 12, h: 6 });
});

it("retains the extremum of a nearly quadratic cubic", () => {
  const bounds = pathBounds("M7.2 0 C-19 0 9.5 0 92.7 0");
  expect(bounds.x).toBeCloseTo(-2.211883, 5);
});
