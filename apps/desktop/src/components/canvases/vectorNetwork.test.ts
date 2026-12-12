import { expect, it } from "vitest";
import {
  bend,
  cutSegment,
  deleteVertices,
  fromPath,
  healVertices,
  mirrorOf,
  paintAt,
  pathFill,
  pointOn,
  regionAt,
  setMirror,
  splitSegment,
  stored,
  toPath,
  transformNetwork,
} from "./vectorNetwork.js";
import { parsePath, pathBounds, resizePath } from "./vectorPath.js";

const square = "M0 0 L10 0 L10 10 L0 10 Z";

it("reads a path into a network and writes the same path back", () => {
  const net = fromPath(square);
  expect(net.vertices).toHaveLength(4);
  expect(net.segments).toHaveLength(4);
  expect(net.regions).toHaveLength(1);
  expect(toPath(net)).toEqual({ d: square, fill: square });
  const curve = "M0 0 C0 8 8 8 8 0";
  expect(toPath(fromPath(curve)).d).toBe(curve);
});

it("joins coincident points from separate subpaths into one vertex", () => {
  const net = fromPath("M0 0 L10 0 M10 0 L10 10 M10 0 L20 0");
  expect(net.vertices).toHaveLength(4);
  expect(net.segments.filter((g) => g.a === 1 || g.b === 1)).toHaveLength(3);
});

it("rounds corners by each vertex's radius, inside the box", () => {
  const net = fromPath(square);
  for (const v of net.vertices) v.radius = 2;
  const { d, fill } = toPath(net);
  expect(d).toMatch(/C/);
  expect(fill).toBe(d);
  expect(pathBounds(d)).toEqual({ x: 0, y: 0, w: 10, h: 10 });
  // A radius past what the sides allow stops at half of each.
  for (const v of net.vertices) v.radius = 100;
  expect(parsePath(toPath(net).d)[0].points).toHaveLength(8);
});

it("rounds a corner next to a curve, and leaves a smooth point alone", () => {
  for (const d of ["M0 0 L10 0 C10 0 10 10 20 10", "M0 0 L10 0 C10 5 15 10 20 10"]) {
    const net = fromPath(d);
    net.vertices[1].radius = 3;
    const round = toPath(net).d;
    expect(round).not.toBe(d);
    expect(parsePath(round)[0].points).toHaveLength(4);
    expect(pathBounds(round)).toEqual(pathBounds(d));
  }
  const smooth = fromPath("M0 0 C5 0 5 0 10 0 C15 0 15 0 20 0");
  smooth.vertices[1].radius = 3;
  expect(toPath(smooth).d).toBe("M0 0 C5 0 5 0 10 0 C15 0 15 0 20 0");
});

it("fills by the layer's rule, so an even-odd star keeps its empty centre", () => {
  const star = "M50 0 L79 90 L2 35 L98 35 L21 90 Z";
  const path = { ...stored(fromPath(star)), width: 100, height: 90, fillRule: "evenodd" as const };
  expect(pathFill(path)).toEqual({ d: star, rule: "evenodd" });
  // Paint judges the old fill by that rule too: the centre stays empty after filling a point.
  const painted = paintAt(fromPath(star), { x: 50, y: 10 }, "evenodd")!;
  expect(regionAt(painted, { x: 50, y: 50 })).not.toBeNull();
  // Painting a filled face clears it, leaving one region fewer.
  const filled = (q: { x: number; y: number }) => paintAt(painted, q, "evenodd")!.regions.length < painted.regions.length;
  expect(filled({ x: 50, y: 50 })).toBe(false);
  expect(filled({ x: 50, y: 5 })).toBe(false);
  expect(filled({ x: 70, y: 82 })).toBe(true);
});

it("keeps an open subpath's fill when another region is painted", () => {
  const net = fromPath("M0 0 L50 0 L50 50 Z M100 0 L150 50 L100 50");
  const painted = paintAt(net, { x: 40, y: 10 })!;
  expect(painted.regions.flatMap((r) => r.loops)).toHaveLength(1);
  expect(toPath(painted).fill).toMatch(/^M100 0/);
});

it("keeps a drawn vertex's radius where a crossing lands on it", () => {
  const net = fromPath("M0 0 L20 0 L20 20 L0 20 Z M10 0 L10 -10");
  net.vertices[4].radius = 3;
  const painted = paintAt(net, { x: 5, y: 5 })!;
  expect(painted.vertices.some((v) => v.x === 10 && v.y === 0 && v.radius === 3)).toBe(true);
});

it("keeps a region through a split, and heals it back", () => {
  const net = fromPath(square);
  const m = splitSegment(net, 0, 0.5);
  expect(net.vertices[m]).toMatchObject({ x: 5, y: 0 });
  expect(net.regions[0].loops[0]).toHaveLength(5);
  healVertices(net, [m]);
  expect(net.segments).toHaveLength(4);
  expect(toPath(net)).toEqual({ d: square, fill: square });
});

it("deletes a vertex with its segments and drops the fill it broke", () => {
  const net = fromPath(square);
  deleteVertices(net, [0]);
  expect(net.vertices).toHaveLength(3);
  expect(net.segments).toHaveLength(2);
  expect(net.regions).toHaveLength(0);
});

it("cuts a segment into two ends that no longer touch", () => {
  const net = fromPath(square);
  const [a, b] = cutSegment(net, 0, 0.5);
  expect(net.vertices[a]).toEqual(net.vertices[b]);
  expect(net.segments).toHaveLength(5);
  expect(net.regions).toHaveLength(0);
  expect(parsePath(toPath(net).d)[0].closed).toBe(false);
});

it("gives a corner mirrored handles and reads the mirroring back", () => {
  const net = fromPath("M0 0 L10 0 L20 10");
  expect(mirrorOf(net, 1)).toBe("none");
  setMirror(net, 1, "length");
  const at = net.segments.flatMap((g) => [g.a === 1 && g.ta, g.b === 1 && g.tb].filter(Boolean));
  expect(at).toHaveLength(2);
  delete net.vertices[1].mirror;
  expect(mirrorOf(net, 1)).toBe("length");
});

it("bends a straight segment through the dragged point", () => {
  const net = fromPath("M0 0 L30 0");
  bend(net, 0, 0.5, { x: 15, y: 10 });
  const p = pointOn(net, 0, 0.5);
  expect(p.x).toBeCloseTo(15);
  expect(p.y).toBeCloseTo(10);
});

it("paints a face and clears it again", () => {
  const net = fromPath(square);
  net.regions = [];
  const filled = paintAt(net, { x: 5, y: 5 })!;
  expect(filled.regions).toHaveLength(1);
  expect(paintAt(filled, { x: 5, y: 5 })!.regions).toHaveLength(0);
  expect(paintAt(net, { x: 20, y: 20 })).toBeNull();
});

it("splits crossing shapes into faces and clears only the one clicked", () => {
  const net = fromPath(square + " M5 5 L15 5 L15 15 L5 15 Z");
  const painted = paintAt(net, { x: 7.5, y: 7.5 })!;
  expect(painted.vertices).toHaveLength(10);
  expect(painted.regions).toHaveLength(2);
  expect(regionAt(painted, { x: 7.5, y: 7.5 })).toMatch(/^M\S+ \S+ L\S+ \S+ L\S+ \S+ L\S+ \S+ Z$/);
});

it("fills around a shape drawn inside another, leaving it a hole", () => {
  const net = fromPath(square + " M3 3 L7 3 L7 7 L3 7 Z");
  net.regions = [];
  const painted = paintAt(net, { x: 1, y: 1 })!;
  expect(painted.regions[0].loops).toHaveLength(2);
  expect(toPath(painted).fill.match(/M/g)).toHaveLength(2);
  expect(paintAt(painted, { x: 5, y: 5 })!.regions).toHaveLength(2);
});

it("fills from the network while it matches d, and from d once it does not", () => {
  const net = fromPath(square);
  for (const v of net.vertices) v.radius = 3;
  net.regions = [];
  const path = { ...stored(net), width: 10, height: 10, fillRule: "nonzero" as const };
  expect(pathFill(path)).toEqual({ d: "", rule: "nonzero" });
  expect(pathFill({ ...path, d: square, fillRule: "evenodd" })).toEqual({ d: square, rule: "evenodd" });
  const resized = resizePath(path, 20, 10);
  expect(resized.network?.vertices[1]).toMatchObject({ x: 20, radius: 3 });
  expect(pathFill(resized).d).toBe("");
});

it("resizes a rounded network so its outline spans the new box", () => {
  const net = fromPath("M0 60 L35 0 L70 60 Z");
  for (const v of net.vertices) v.radius = 20;
  const { x, y, w, h } = pathBounds(toPath(net).d);
  const base = stored(transformNetwork(net, [1, 0, 0, 1, -x, -y]));
  const path = { ...base, width: w, height: h, fillRule: "nonzero" as const };
  for (const [width, height] of [[w * 3, h * 3], [w / 3, h / 3], [w * 2, h]]) {
    const b = pathBounds(resizePath(path, width, height).d);
    expect(b.x).toBeCloseTo(0, 1);
    expect(b.y).toBeCloseTo(0, 1);
    expect(b.w).toBeCloseTo(width, 1);
    expect(b.h).toBeCloseTo(height, 1);
  }
});
