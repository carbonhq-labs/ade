import { expect, it } from "vitest";
import { newLayer } from "./document";
import {
  add,
  anchor,
  dragHandle,
  editablePaths,
  editedLayer,
  rotate,
  split,
  sub,
  togglePoint,
} from "./vectorEdit";
import { parsePath, serializePath } from "./vectorPath";
it("preserves the world position of untouched points when a rotated path is rebased", () => {
  const l = newLayer("Vector", "p", null, 40, 30);
  l.style.rotate = "30deg";
  l.path = { d: "M0 0 L80 50", width: 80, height: 50, fillRule: "nonzero" };
  const paths = parsePath(l.path.d);
  paths[0].points[0].x = -24;
  const next = editedLayer(l, paths);
  function world(layer: typeof l) {
    const p = parsePath(layer.path!.d)[0].points[1],
      center = { x: layer.path!.width / 2, y: layer.path!.height / 2 };
    return add(add(layer, center), rotate(sub(p, center), 30));
  }
  expect(world(next).x).toBeCloseTo(world(l).x, 6);
  expect(world(next).y).toBeCloseTo(world(l).y, 6);
});
it("splits a cubic exactly and retains opposite handle length during a smooth drag", () => {
  const [a, b] = editablePaths("M0 0 C0 60 60 60 60 0")[0].points;
  const mid = split(a, b, 0.5);
  expect(mid).toEqual({
    x: 30,
    y: 45,
    in: { x: 15, y: 45 },
    out: { x: 45, y: 45 },
  });
  dragHandle(mid, "out", { x: 30, y: 70 }, false);
  expect(mid.in).toEqual({ x: 30, y: 30 });
  dragHandle(mid, "out", { x: 45, y: 45 }, true);
  expect(mid.in).toEqual({ x: 30, y: 30 });
});
it("toggles a corner back after a serialization round trip", () => {
  const path = {
    points: [anchor({ x: 0, y: 0 }), anchor({ x: 20, y: 20 }), anchor({ x: 40, y: 0 })],
    closed: false,
  };
  togglePoint(path, 1);
  const paths = editablePaths(serializePath([path]));
  togglePoint(paths[0], 1);
  expect(serializePath(paths)).toBe("M0 0 L20 20 L40 0");
});
