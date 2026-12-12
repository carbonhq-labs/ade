import { add, anchor, length, mix, scale, sub, unit } from "./vectorEdit";
import type { Point, Subpath } from "./vectorPath";
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y;
function simplify(points: Point[], tolerance: number): Point[] {
  const first = points[0],
    last = points.at(-1)!,
    v = sub(last, first);
  let max = tolerance,
    index = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const t = Math.max(0, Math.min(1, dot(sub(points[i], first), v) / (dot(v, v) || 1)));
    const error = length(sub(points[i], mix(first, last, t)));
    if (error > max) {
      max = error;
      index = i;
    }
  }
  return index
    ? [
        ...simplify(points.slice(0, index + 1), tolerance).slice(0, -1),
        ...simplify(points.slice(index), tolerance),
      ]
    : [first, last];
}
export function pencilFit(samples: Point[], zoom: number): Subpath {
  const clean = samples.filter((p, i) => !i || length(sub(p, samples[i - 1])) > 0.0001);
  const closed = clean.length > 2 && length(sub(clean[0], clean.at(-1)!)) * zoom <= 8;
  if (clean.length < 2) return { points: clean.map(anchor), closed: false };
  if (closed) clean[clean.length - 1] = clean[0];
  const points = simplify(clean, 0.35 / zoom),
    result = [anchor(points[0])];
  function fit(start: number, end: number, left: Point, right: Point) {
    const a = points[start],
      b = points[end],
      u = [0];
    for (let i = start + 1; i <= end; i++) u.push(u.at(-1)! + length(sub(points[i], points[i - 1])));
    const total = u.at(-1)!;
    let xx = 0,
      xy = 0,
      yy = 0,
      vx = 0,
      vy = 0;
    for (let i = 0; i < u.length; i++) {
      const t = u[i] / (total || 1),
        s = 1 - t,
        l = scale(left, 3 * s * s * t),
        r = scale(right, 3 * s * t * t);
      const residual = sub(points[start + i], mix(a, b, t * t * (3 - 2 * t)));
      xx += dot(l, l);
      xy += dot(l, r);
      yy += dot(r, r);
      vx += dot(l, residual);
      vy += dot(r, residual);
    }
    const det = xx * yy - xy * xy;
    let alpha = (vx * yy - vy * xy) / det,
      beta = (vy * xx - vx * xy) / det;
    if (!(alpha > 0 && beta > 0)) {
      alpha = beta = length(sub(b, a)) / 3;
    }
    const h = add(a, scale(left, alpha)),
      k = add(b, scale(right, beta));
    let worst = 1.15 / zoom,
      at = 0;
    for (let i = 1; i < u.length - 1; i++) {
      const t = u[i] / total;
      const p = mix(mix(mix(a, h, t), mix(h, k, t), t), mix(mix(h, k, t), mix(k, b, t), t), t);
      const err = length(sub(p, points[start + i]));
      if (err > worst) {
        worst = err;
        at = start + i;
      }
    }
    if (at) {
      const tangent = unit(sub(points[at + 1], points[at - 1]));
      fit(start, at, left, scale(tangent, -1));
      fit(at, end, tangent, right);
    } else {
      result.at(-1)!.out = h;
      result.push({ ...anchor(b), in: k });
    }
  }
  fit(0, points.length - 1, unit(sub(points[1], points[0])), unit(sub(points.at(-2)!, points.at(-1)!)));
  if (closed) result[0].in = result.pop()!.in;
  return { points: result, closed };
}
