import { hasNetwork, stored, toPath, transformNetwork } from "./vectorNetwork.js";

const numeric = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const arity = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7 };

function format(n) {
  if (!Number.isFinite(n)) throw Error("Path coordinates must be finite.");
  return String(Number(n.toFixed(3)));
}
function command(op, values) {
  return op + values.map(format).join(" ");
}

// Endpoint-to-center parameterization from the SVG implementation notes.
function arc(x, y, [rx, ry, degrees, large, sweep, endX, endY]) {
  if (rx < 0 || ry < 0) throw Error("Arc radii must be non-negative.");
  if (x === endX && y === endY) return [];
  if (!rx || !ry) return [command("L", [endX, endY])];
  const phi = (degrees * Math.PI) / 180,
    cos = Math.cos(phi),
    sin = Math.sin(phi);
  const dx = (x - endX) / 2,
    dy = (y - endY) / 2;
  const u = cos * dx + sin * dy,
    v = -sin * dx + cos * dy;
  const ratio = Math.hypot(u / rx, v / ry);
  const scale = Math.max(1, ratio);
  rx *= scale;
  ry *= scale;
  const factor = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (scale / ratio) ** 2 - 1));
  const cx = (factor * rx * v) / ry,
    cy = (-factor * ry * u) / rx;
  let start = Math.atan2((v - cy) / ry, (u - cx) / rx);
  let delta = Math.atan2((-v - cy) / ry, (-u - cx) / rx) - start;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  const count = Math.ceil(Math.abs(delta) / (Math.PI / 2)),
    step = delta / count;
  const map = (a, b) => [
    (x + endX) / 2 + cos * (cx + rx * a) - sin * (cy + ry * b),
    (y + endY) / 2 + sin * (cx + rx * a) + cos * (cy + ry * b),
  ];
  const result = [];
  for (let i = 0; i < count; i++) {
    const end = start + step,
      k = (4 / 3) * Math.tan(step / 4);
    result.push(
      command("C", [
        ...map(Math.cos(start) - k * Math.sin(start), Math.sin(start) + k * Math.cos(start)),
        ...map(Math.cos(end) + k * Math.sin(end), Math.sin(end) - k * Math.cos(end)),
        ...(i + 1 === count ? [endX, endY] : map(Math.cos(end), Math.sin(end))),
      ]),
    );
    start = end;
  }
  return result;
}

export function normalizePath(d) {
  if (typeof d !== "string" || d.length > 500000) throw Error("Invalid or oversized SVG path.");
  let i = 0,
    op = "",
    x = 0,
    y = 0,
    mx = 0,
    my = 0,
    previous = "",
    hx = 0,
    hy = 0;
  const result = [];
  const space = () => {
    while (i < d.length && /[ \t\r\n]/.test(d[i])) i++;
  };
  const fail = () => {
    throw Error("Invalid SVG path at character " + i + ".");
  };
  space();
  while (i < d.length) {
    const explicit = /[a-z]/i.test(d[i]);
    if (explicit) op = d[i++];
    if (!op) fail();
    const k = op.toUpperCase(),
      rel = k !== op;
    if (!result.length && k !== "M") fail();
    if (previous === "Z" && k !== "Z" && k !== "M") result.push(command("M", [x, y]));
    if (k === "Z") {
      if (previous !== "Z") result.push("Z");
      x = mx;
      y = my;
      op = "";
    } else {
      if (!Object.hasOwn(arity, k)) fail();
      const p = [];
      for (let j = 0; j < arity[k]; j++) {
        space();
        if ((j || !explicit) && d[i] === ",") {
          i++;
          space();
        }
        numeric.lastIndex = i;
        if (k === "A" && (j === 3 || j === 4)) {
          if (d[i] !== "0" && d[i] !== "1") fail();
          p.push(Number(d[i++]));
        } else {
          const m = numeric.exec(d);
          if (!m || !Number.isFinite(Number(m[0]))) fail();
          i = numeric.lastIndex;
          p.push(Number(m[0]));
        }
      }
      if (rel) {
        if (k === "H") p[0] += x;
        else if (k === "V") p[0] += y;
        else
          for (let j = k === "A" ? 5 : 0; j < p.length; j += 2) {
            p[j] += x;
            p[j + 1] += y;
          }
      }
      if (k === "H") p.push(y);
      if (k === "V") p.unshift(x);
      if (k === "S" || k === "T") {
        const reflect = k === "S" ? ["C", "S"].includes(previous) : ["Q", "T"].includes(previous);
        p.unshift(reflect ? 2 * x - hx : x, reflect ? 2 * y - hy : y);
      }
      if (k === "Q" || k === "T") {
        [hx, hy] = p;
        result.push(
          command("C", [
            x + ((hx - x) * 2) / 3,
            y + ((hy - y) * 2) / 3,
            p[2] + ((hx - p[2]) * 2) / 3,
            p[3] + ((hy - p[3]) * 2) / 3,
            ...p.slice(-2),
          ]),
        );
      } else if (k === "A") result.push(...arc(x, y, p));
      else {
        result.push(command({ H: "L", V: "L", S: "C" }[k] ?? k, p));
        if (k === "C" || k === "S") [hx, hy] = p.slice(2, 4);
      }
      [x, y] = p.slice(-2);
      if (k === "M") {
        mx = x;
        my = y;
        op = rel ? "l" : "L";
      }
    }
    previous = k;
    space();
  }
  return result.join(" ");
}

export function parsePath(d) {
  const paths = [];
  let sub, last;
  const point = (x, y) => ({ x, y, in: null, out: null });
  for (const match of d.matchAll(/([MLCZ])([^MLCZ]*)/g)) {
    const k = match[1],
      p = match[2].trim().split(" ").map(Number);
    if (k === "Z") {
      sub.closed = true;
      const first = sub.points[0];
      if (last.in && last.x === first.x && last.y === first.y) {
        first.in = last.in;
        sub.points.pop();
      }
      last = first;
      continue;
    }
    if (k === "M" || sub?.closed) {
      sub = { closed: false, points: k === "M" ? [] : [point(last.x, last.y)] };
      paths.push(sub);
      last = sub.points[0];
    }
    const next = point(...p.slice(-2));
    if (k === "C") {
      last.out = { x: p[0], y: p[1] };
      next.in = { x: p[2], y: p[3] };
    }
    sub.points.push(next);
    last = next;
  }
  return paths;
}
export function serializePath(subpaths) {
  const result = [];
  for (const { points, closed } of subpaths) {
    if (!points.length) continue;
    const xy = (p) => [p.x, p.y];
    const segment = (a, b) =>
      result.push(
        a.out || b.in ? command("C", [...xy(a.out ?? a), ...xy(b.in ?? b), ...xy(b)]) : command("L", xy(b)),
      );
    result.push(command("M", xy(points[0])));
    for (let i = 1; i < points.length; i++) segment(points[i - 1], points[i]);
    if (closed) {
      if (points.at(-1).out || points[0].in) segment(points.at(-1), points[0]);
      result.push("Z");
    }
  }
  return result.join(" ");
}
export function transformPath(d, [a, b, c, m, e, f]) {
  return d
    .replace(/([MLC])([^MLCZ]*)/g, (_, op, body) => {
      const coords = body.trim().split(" ").map(Number);
      for (let i = 0; i < coords.length; i += 2) {
        const x = coords[i],
          y = coords[i + 1];
        coords[i] = a * x + c * y + e;
        coords[i + 1] = b * x + m * y + f;
      }
      return command(op, coords) + " ";
    })
    .trim();
}
export function pathBounds(d) {
  const min = [Infinity, Infinity],
    max = [-Infinity, -Infinity];
  for (const { points, closed } of parsePath(d)) {
    for (let i = 0; i < points.length; i++)
      for (const [axis, key] of ["x", "y"].entries()) {
        const record = (v) => {
          min[axis] = Math.min(min[axis], v);
          max[axis] = Math.max(max[axis], v);
        };
        const end = points[i],
          start = points[i - 1] ?? (closed ? points.at(-1) : null);
        record(end[key]);
        if (!start || (!start.out && !end.in)) continue;
        const a = start[key],
          b = (start.out ?? start)[key],
          c = (end.in ?? end)[key],
          f = end[key];
        const A = f - 3 * c + 3 * b - a,
          B = 2 * (c - 2 * b + a),
          C = b - a;
        const root = Math.sqrt(B * B - 4 * A * C);
        // The conjugate root keeps nearly quadratic cubics from losing their interior extremum.
        const q = -0.5 * (B + (B < 0 ? -root : root));
        for (const t of A === 0 ? [-C / B] : [q / A, C / q]) {
          if (t > 0 && t < 1)
            record((1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * f);
        }
      }
  }
  return min[0] === Infinity
    ? { x: 0, y: 0, w: 0, h: 0 }
    : { x: min[0], y: min[1], w: max[0] - min[0], h: max[1] - min[1] };
}
export function rebasePath(d) {
  const { x, y, w, h } = pathBounds(d);
  return { d: transformPath(d, [1, 0, 0, 1, -x, -y]), x, y, width: w || 1, height: h || 1 };
}
/**
 * `net` scaled by `matrix`, then corrected until its rounded outline spans the box: radii keep
 * their size while the vertices scale, so the outline alone never lands exactly on it.
 */
function fitNetwork(net, matrix, width, height) {
  let next = transformNetwork(net, matrix);
  for (let i = 0; i < 8; i++) {
    const b = pathBounds(toPath(next).d);
    if (Math.max(Math.abs(b.x), Math.abs(b.y), Math.abs(b.w - width), Math.abs(b.h - height)) < 1e-3) break;
    // The outline trails the vertices by about the radii, so the vertex span takes the outline's error.
    const xs = next.vertices.map((v) => v.x),
      ys = next.vertices.map((v) => v.y);
    const x0 = Math.min(...xs),
      y0 = Math.min(...ys),
      vw = Math.max(...xs) - x0,
      vh = Math.max(...ys) - y0;
    const sx = vw > 1e-9 ? Math.max(0.01, (vw + width - b.w) / vw) : 1,
      sy = vh > 1e-9 ? Math.max(0.01, (vh + height - b.h) / vh) : 1;
    next = transformNetwork(next, [sx, 0, 0, sy, x0 - x0 * sx, y0 - y0 * sy]);
    const moved = pathBounds(toPath(next).d);
    next = transformNetwork(next, [1, 0, 0, 1, -moved.x, -moved.y]);
  }
  return next;
}
export function resizePath(path, width, height) {
  if (![width, height].every((n) => Number.isFinite(n) && n > 0))
    throw Error("Vector dimensions must be positive pixel lengths.");
  const matrix = [width / path.width, 0, 0, height / path.height, 0, 0];
  // The network scales with it and writes `d` again, so corner radii keep their size.
  if (hasNetwork(path)) return { ...path, ...stored(fitNetwork(path.network, matrix, width, height)), width, height };
  const { network: _stale, ...rest } = path;
  return { ...rest, d: transformPath(path.d, matrix), width, height };
}
