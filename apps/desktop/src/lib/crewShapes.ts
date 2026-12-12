// Crew bodies: soft silhouettes in a 100×100 box centred on (50, 50), which bot-avatars
// inflates, turns and puts a face on.
// Paths are built from a few parameters at import rather than pasted in, so a
// shape stays editable as numbers.

type Point = [number, number];

const C = 50;
const round = (n: number) => Math.round(n * 10) / 10;
const rotate = ([x, y]: Point, deg: number): Point => {
  const a = (deg * Math.PI) / 180;
  return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
};

/// A closed Catmull-Rom spline through the points, centred on the box.
function smooth(points: Point[]): string {
  const p = points.map(([x, y]): Point => [x + C, y + C]);
  const at = (i: number) => p[(i + p.length) % p.length];
  let d = `M${round(p[0][0])} ${round(p[0][1])}`;
  for (let i = 0; i < p.length; i++) {
    const [p0, p1, p2, p3] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += `C${round(c1[0])} ${round(c1[1])} ${round(c2[0])} ${round(c2[1])} ${round(p2[0])} ${round(p2[1])}`;
  }
  return `${d}Z`;
}

/// Samples a radius per angle (0 = right, clockwise) around the centre.
function polar(radius: (theta: number) => number, samples = 96, tilt = 0): string {
  return smooth(Array.from({ length: samples }, (_, i) => {
    const t = (i / samples) * Math.PI * 2;
    const r = radius(t);
    return rotate([r * Math.cos(t), r * Math.sin(t)], tilt);
  }));
}

/// The outline of overlapping circles, seen from the centre: puffs, lobes and petals.
function circles(list: Array<[x: number, y: number, r: number]>, tilt = 0): string {
  return polar((t) => {
    const dx = Math.cos(t), dy = Math.sin(t);
    let best = 0;
    for (const [x, y, r] of list) {
      const along = dx * x + dy * y;
      const disc = along * along - (x * x + y * y - r * r);
      if (disc >= 0) best = Math.max(best, along + Math.sqrt(disc));
    }
    return best;
  }, 120, tilt);
}

/// A superellipse: `n` 2 is an ellipse, higher squares it off.
function squircle(a: number, b: number, n: number, tilt = 0): string {
  return smooth(Array.from({ length: 72 }, (_, i) => {
    const t = (i / 72) * Math.PI * 2;
    const c = Math.cos(t), s = Math.sin(t);
    return rotate([a * Math.sign(c) * Math.abs(c) ** (2 / n), b * Math.sign(s) * Math.abs(s) ** (2 / n)], tilt);
  }));
}

/// A regular polygon whose corners are cut back by `corner` units and rounded,
/// moved down by `dy` where its centre is not the middle of what it covers.
function polygon(sides: number, r: number, corner: number, tilt = 0, dy = 0): string {
  const v = Array.from({ length: sides }, (_, i) => {
    const a = (i / sides) * Math.PI * 2 - Math.PI / 2;
    const [x, y] = rotate([r * Math.cos(a), r * Math.sin(a)], tilt);
    return [x, y + dy] as Point;
  });
  const toward = (from: Point, to: Point): Point => {
    const len = Math.hypot(to[0] - from[0], to[1] - from[1]);
    return [from[0] + ((to[0] - from[0]) * corner) / len, from[1] + ((to[1] - from[1]) * corner) / len];
  };
  const fmt = ([x, y]: Point) => `${round(x + C)} ${round(y + C)}`;
  const mix = (a: Point, b: Point, k: number): Point => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
  let d = "";
  v.forEach((corner_, i) => {
    const prev = v[(i - 1 + sides) % sides], next = v[(i + 1) % sides];
    const a = toward(corner_, prev), b = toward(corner_, next);
    d += `${i ? "L" : "M"}${fmt(a)}C${fmt(mix(a, corner_, 0.7))} ${fmt(mix(b, corner_, 0.7))} ${fmt(b)}`;
  });
  return `${d}Z`;
}

export interface CrewShape { id: string; d: string }

/// The geometric heart: a square turned 45° with a half circle on each upper side,
/// its bottom corner rounded by `r`. `s` is the square's side.
function heart(s: number, r: number): string {
  const k = s / Math.SQRT2;
  // Centred on the height the rounded corner leaves: lobe tops to the corner's arc.
  const b = (1.5 * k + s / 2 + r * (Math.SQRT2 - 1)) / 2;
  const fmt = (x: number, y: number) => `${round(x + C)} ${round(y + C)}`;
  const t = r / Math.SQRT2;
  return `M${fmt(-t, b - t)}L${fmt(-k, b - k)}A${s / 2} ${s / 2} 0 0 1 ${fmt(0, b - 2 * k)}`
    + `A${s / 2} ${s / 2} 0 0 1 ${fmt(k, b - k)}L${fmt(t, b - t)}A${r} ${r} 0 0 1 ${fmt(-t, b - t)}Z`;
}

// A session's shape is picked by the list's order and length: a reorder, an
// addition or a removal re-faces existing crew members.
export const CREW_SHAPES: readonly CrewShape[] = [
  { id: "circle", d: polar(() => 39) },
  { id: "cloud", d: circles([[0, -11, 24], [-23, 4, 18], [23, 4, 18], [-10, 14, 18], [10, 14, 18]]) },
  { id: "square", d: squircle(36, 36, 3.6, -16) },
  { id: "spark", d: polar((t) => 25 + 18 * ((1 + Math.cos(4 * t)) / 2) ** 2.4, 128, -12) },
  { id: "clover", d: circles([[-13, -12, 20], [14, -11, 20], [-13, 13, 20], [14, 13, 19]], 8) },
  { id: "heart", d: heart(44, 10) },
  { id: "flower", d: polar((t) => 33 + 9 * Math.abs(Math.cos(3 * t)) ** 0.7, 144, 10) },
  { id: "egg", d: polar((t) => 36 + 11 * Math.max(0, Math.cos(t + 2.2)) ** 5) },
  { id: "bean", d: squircle(42, 30, 2.6, -10) },
  { id: "pick", d: polygon(3, 47, 22, 32) },
  { id: "pentagon", d: polygon(5, 42, 14, 14) },
  { id: "burst", d: polar((t) => 31 + 10 * ((1 + Math.cos(8 * t)) / 2) ** 1.6, 160, 6) },
  { id: "hexagon", d: polygon(6, 41, 12, 8) },
  { id: "cone", d: polygon(3, 50, 28, 0, 8) },
];

// The reference's swatches, white pulled to a warm grey so it holds on a light page.
// Changing this list re-colours crew members, as changing the shapes re-faces them.
export const CREW_COLORS: readonly string[] = [
  "#d6d3d1", "#a87545", "#e5484d", "#ec6b2d", "#f0a033", "#f2cd3c",
  "#4fb366", "#3faea0", "#3d82f2", "#8b5cf6", "#e44c9c", "#8c8c8c",
];
