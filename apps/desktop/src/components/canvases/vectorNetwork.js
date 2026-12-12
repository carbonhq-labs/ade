// A vector network, Figma's model for a vector: vertices joined by any number of segments, and
// regions that say which enclosed areas are filled. It rides beside `path.d`, which is still the
// layer's SVG path and is regenerated from the network on every edit, so everything that only
// reads `d` keeps working. `hash` records which `d` the network produced: anything else that
// rewrites `d` (an agent, an import) leaves a network that no longer matches, and it is ignored.
import { normalizePath, parsePath } from "./vectorPath.js";

const near = 1e-6;
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const scale = (p, k) => ({ x: p.x * k, y: p.y * k });
const len = (p) => Math.hypot(p.x, p.y);
const unit = (p) => scale(p, 1 / (len(p) || 1));
const dot = (a, b) => a.x * b.x + a.y * b.y;
const mix = (a, b, t) => add(a, scale(sub(b, a), t));
const copy = (p) => p && { x: p.x, y: p.y };

/** A short fingerprint of a path string, so a network can tell whether `d` is still its own. */
export function pathHash(d) {
  let h = 0x811c9dc5;
  for (let i = 0; i < d.length; i++) {
    h ^= d.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + ":" + d.length;
}

const checked = new WeakMap();
/**
 * Whether the stored network belongs to this `d` and is well formed. The file is anyone's to
 * write, so indices are checked before anything walks them.
 */
function current(path) {
  const net = path.network;
  if (!net || typeof net !== "object" || net.hash !== pathHash(path.d)) return false;
  let ok = checked.get(net);
  if (ok === undefined) {
    const finite = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y);
    const count = Array.isArray(net.vertices) ? net.vertices.length : -1;
    const index = (i, n) => Number.isInteger(i) && i >= 0 && i < n;
    ok =
      count >= 0 &&
      net.vertices.every(finite) &&
      Array.isArray(net.segments) &&
      net.segments.every((g) => g && index(g.a, count) && index(g.b, count) && (g.ta === null || finite(g.ta)) && (g.tb === null || finite(g.tb))) &&
      Array.isArray(net.regions) &&
      net.regions.every((r) => Array.isArray(r?.loops) && r.loops.every((l) => Array.isArray(l) && l.every((e) => Array.isArray(e) && index(e[0], net.segments.length))));
    checked.set(net, ok);
  }
  return ok;
}

/** The layer's network when it is current, or one read off `d`. Never mutate the answer. */
export function networkOf(path) {
  if (current(path)) return path.network;
  return fromPath(path.d);
}

/** Whether `path.network` is the one `d` came from; a stale one is ignored everywhere. */
export function hasNetwork(path) {
  return current(path);
}

const fills = new WeakMap();
/**
 * What a vector's fill paints: the network's regions when it is current, else `d`. Both go by the
 * layer's fill rule, so an even-odd star keeps its empty centre once edited.
 */
export function pathFill(path) {
  const net = path.network;
  if (!current(path)) return { d: path.d, rule: path.fillRule };
  let fill = fills.get(net);
  if (fill === undefined) fills.set(net, (fill = toPath(net).fill));
  return { d: fill, rule: path.fillRule ?? "nonzero" };
}

/** A network from an SVG path, coincident points joined into one vertex. */
export function fromPath(d) {
  const paths = parsePath(d);
  // SVG writes an absent handle as a control point on its anchor.
  for (const path of paths)
    for (const p of path.points)
      for (const side of ["in", "out"]) if (p[side]?.x === p.x && p[side]?.y === p.y) p[side] = null;
  return fromSubpaths(paths);
}

/**
 * A network from subpaths. Every subpath's loop becomes part of one region, in its drawn
 * direction, so the layer's fill rule fills it as it filled `d`.
 */
export function fromSubpaths(paths) {
  const vertices = [],
    segments = [],
    index = new Map(),
    loops = [];
  const vertexAt = (p) => {
    const key = Math.round(p.x * 1000) + "," + Math.round(p.y * 1000);
    let i = index.get(key);
    if (i === undefined) {
      i = vertices.length;
      vertices.push({ x: p.x, y: p.y });
      index.set(key, i);
    }
    return i;
  };
  for (const path of paths) {
    const pts = path.points;
    if (!pts.length) continue;
    const ids = pts.map(vertexAt);
    const loop = [];
    const count = path.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < count; i++) {
      const j = (i + 1) % pts.length,
        ta = copy(pts[i].out),
        tb = copy(pts[j].in);
      if (ids[i] === ids[j] && !ta && !tb) continue;
      loop.push([segments.length, false]);
      segments.push({ a: ids[i], b: ids[j], ta, tb });
    }
    // An open subpath fills as if closed by a straight line, as SVG paints it.
    if (loop.length >= (path.closed ? 1 : 2)) loops.push(loop);
  }
  return { vertices, segments, regions: loops.length ? [{ loops }] : [] };
}

/** A segment walked one way: from, to, and the control points at each end (null when straight). */
function step(net, s, rev) {
  const g = net.segments[s];
  return rev ? { s, from: g.b, to: g.a, c0: g.tb, c1: g.ta } : { s, from: g.a, to: g.b, c0: g.ta, c1: g.tb };
}

/** How many segment ends meet at each vertex. */
export function degrees(net) {
  const deg = net.vertices.map(() => 0);
  for (const g of net.segments) {
    deg[g.a]++;
    deg[g.b]++;
  }
  return deg;
}

/** The segment ends at each vertex: `end` is "a" or "b", the side of the segment the vertex sits on. */
export function incidence(net) {
  const at = net.vertices.map(() => []);
  net.segments.forEach((g, s) => {
    at[g.a].push({ s, end: "a" });
    at[g.b].push({ s, end: "b" });
  });
  return at;
}

const fmt = (n) => String(Number(n.toFixed(3)));
const xy = (p) => fmt(p.x) + " " + fmt(p.y);

/**
 * Writes a run of segments as path commands, rounding each straight corner whose vertex has a
 * radius and exactly two segments. The radius shrinks where the corner's segments are too short,
 * half of each being the most one corner may take, so two rounded neighbours never overlap.
 */
function emit(net, steps, closed, deg, out) {
  if (!steps.length) return;
  const V = net.vertices;
  const n = steps.length;
  const loops = closed && steps.at(-1).to === steps[0].from;
  // Each step as a cubic over [u0, u1]; a rounded corner trims the ends it takes.
  const curves = steps.map((st) => ({
    c: [V[st.from], st.c0 ?? V[st.from], st.c1 ?? V[st.to], V[st.to]],
    straight: !st.c0 && !st.c1,
    u0: 0,
    u1: 1,
  }));
  const corners = [];
  for (let i = 0; i < n; i++) {
    const a = steps[i],
      b = i + 1 < n ? steps[i + 1] : loops ? steps[0] : null;
    const v = a.to,
      r = V[v].radius;
    if (!b || !r || deg[v] !== 2) continue;
    const ca = curves[i],
      cb = curves[(i + 1) % n];
    // Each side leaves the corner along its handle there, or toward its far handle when it has none.
    const toIn = sub(len(sub(ca.c[2], V[v])) > near ? ca.c[2] : ca.c[1], V[v]),
      toOut = sub(len(sub(cb.c[1], V[v])) > near ? cb.c[1] : cb.c[2], V[v]);
    if (len(toIn) < near || len(toOut) < near) continue;
    const theta = Math.acos(Math.max(-1, Math.min(1, dot(unit(toIn), unit(toOut)))));
    if (theta < 1e-3 || theta > Math.PI - 1e-3) continue;
    const chord = (c) => len(sub(c.c[3], c.c[0]));
    const t = Math.min(r / Math.tan(theta / 2), chord(ca) / 2, chord(cb) / 2);
    ca.u1 = reach(ca.c, V[v], t, true);
    cb.u0 = reach(cb.c, V[v], t, false);
    corners[i] = { k: (4 / 3) * Math.tan((Math.PI - theta) / 4) * t * Math.tan(theta / 2), a: ca, b: cb };
  }
  const parts = curves.map(({ c, u0, u1 }) => part(c, u0, u1));
  let cur = parts[0][0];
  out.push("M" + xy(cur));
  curves.forEach((curve, i) => {
    const [, c0, c1, end] = parts[i];
    const corner = corners[i];
    // Z draws the last straight line back to the start.
    if (loops && i === n - 1 && !corner && curve.straight) return;
    out.push(curve.straight ? "L" + xy(end) : "C" + xy(c0) + " " + xy(c1) + " " + xy(end));
    cur = end;
    if (corner) {
      // The arc leaves along each curve's own tangent, so a curved side stays smooth into it.
      const B = parts[(i + 1) % n][0];
      const dirA = unit(derivative(...corner.a.c, corner.a.u1)),
        dirB = unit(derivative(...corner.b.c, corner.b.u0));
      out.push("C" + xy(add(end, scale(dirA, corner.k))) + " " + xy(sub(B, scale(dirB, corner.k))) + " " + xy(B));
      cur = B;
    }
  });
  if (closed) out.push("Z");
}

/** The parameter where a cubic comes within `distance` of `corner`, searching from its end or its start. */
function reach(c, corner, distance, fromEnd) {
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    const far = len(sub(cubic(...c, mid), corner)) > distance;
    if (far === fromEnd) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** The control points of a cubic between parameters `u0` and `u1`, by de Casteljau. */
function part(c, u0, u1) {
  const split = ([a, b, d, e], t) => {
    const ab = mix(a, b, t),
      bd = mix(b, d, t),
      de = mix(d, e, t);
    const abd = mix(ab, bd, t),
      bde = mix(bd, de, t);
    const m = mix(abd, bde, t);
    return [[a, ab, abd, m], [m, bde, de, e]];
  };
  const left = u1 < 1 ? split(c, u1)[0] : c;
  return u0 > 0 ? split(left, u0 / u1)[1] : left;
}

/** Splits the segments into runs that meet only at vertices with other than two segments, and closed loops. */
function chains(net, deg) {
  const at = net.vertices.map(() => []);
  net.segments.forEach((g, s) => {
    at[g.a].push({ s, rev: false });
    at[g.b].push({ s, rev: true });
  });
  const used = new Uint8Array(net.segments.length);
  const walk = (first) => {
    const steps = [];
    for (let cur = first; cur; ) {
      used[cur.s] = 1;
      const st = step(net, cur.s, cur.rev);
      steps.push(st);
      if (deg[st.to] !== 2) break;
      cur = at[st.to].find((e) => !used[e.s]);
    }
    return steps;
  };
  const result = [];
  at.forEach((list, v) => {
    if (deg[v] === 2) return;
    for (const e of list) if (!used[e.s]) result.push({ steps: walk(e), closed: false });
  });
  net.segments.forEach((_, s) => {
    if (used[s]) return;
    const steps = walk({ s, rev: false });
    result.push({ steps, closed: steps.at(-1).to === steps[0].from });
  });
  return result;
}

/** The network's stroke path `d` and its fill path, corners rounded in both. */
export function toPath(net) {
  const deg = degrees(net);
  const stroke = [];
  for (const { steps, closed } of chains(net, deg)) emit(net, steps, closed, deg, stroke);
  const fill = [];
  for (const region of net.regions)
    for (const loop of region.loops)
      emit(net, loop.map(([s, rev]) => step(net, s, rev)), true, deg, fill);
  return { d: normalizePath(stroke.join(" ")), fill: normalizePath(fill.join(" ")) };
}

/** The network as stored on a layer: its `d`, and the network carrying that `d`'s hash. */
export function stored(net) {
  const { d } = toPath(net);
  return { d, network: { vertices: net.vertices, segments: net.segments, regions: net.regions, hash: pathHash(d) } };
}

/** Applies an affine matrix `[a, b, c, d, e, f]` to every vertex and control point. */
export function transformNetwork(net, [a, b, c, m, e, f]) {
  const map = (p) => p && { x: a * p.x + c * p.y + e, y: b * p.x + m * p.y + f };
  return {
    ...net,
    vertices: net.vertices.map((v) => ({ ...v, ...map(v) })),
    segments: net.segments.map((g) => ({ ...g, ta: map(g.ta), tb: map(g.tb) })),
  };
}

function cubic(a, c0, c1, b, t) {
  const u = 1 - t;
  return {
    x: u * u * u * a.x + 3 * u * u * t * c0.x + 3 * u * t * t * c1.x + t * t * t * b.x,
    y: u * u * u * a.y + 3 * u * u * t * c0.y + 3 * u * t * t * c1.y + t * t * t * b.y,
  };
}
function derivative(a, c0, c1, b, t) {
  const u = 1 - t;
  return {
    x: 3 * u * u * (c0.x - a.x) + 6 * u * t * (c1.x - c0.x) + 3 * t * t * (b.x - c1.x),
    y: 3 * u * u * (c0.y - a.y) + 6 * u * t * (c1.y - c0.y) + 3 * t * t * (b.y - c1.y),
  };
}
const controls = (net, s) => {
  const g = net.segments[s],
    a = net.vertices[g.a],
    b = net.vertices[g.b];
  return [a, g.ta ?? a, g.tb ?? b, b];
};

/** The point at `t` along segment `s`. */
export function pointOn(net, s, t) {
  return cubic(...controls(net, s), t);
}

/** Segment `s` as a polyline with the parameter of each point; a straight one is its two ends. */
export function flatten(net, s, steps = 24) {
  const g = net.segments[s];
  const n = g.ta || g.tb ? steps : 1;
  const c = controls(net, s);
  return Array.from({ length: n + 1 }, (_, i) => ({ ...cubic(...c, i / n), t: i / n }));
}

/** Where on segment `s` lies closest to `p`, and how far away that is. */
export function nearest(net, s, p) {
  const at = (t) => len(sub(pointOn(net, s, t), p));
  let best = 0,
    dist = Infinity;
  for (let n = 0; n <= 48; n++) {
    const d = at(n / 48);
    if (d < dist) [best, dist] = [n / 48, d];
  }
  let from = Math.max(0, best - 1 / 48),
    to = Math.min(1, best + 1 / 48);
  for (let n = 0; n < 24; n++) {
    const l = (2 * from + to) / 3,
      r = (from + 2 * to) / 3;
    if (at(l) < at(r)) to = r;
    else from = l;
  }
  const t = (from + to) / 2;
  return { t, dist: at(t) };
}

/** Splits segment `s` at `t` and answers the new vertex. Regions running through `s` run through both halves. */
export function splitSegment(net, s, t) {
  const g = net.segments[s];
  const [a, c0, c1, b] = controls(net, s);
  const curved = g.ta || g.tb;
  const left = mix(a, c0, t),
    middle = mix(c0, c1, t),
    right = mix(c1, b, t);
  const inner = mix(left, middle, t),
    outer = mix(middle, right, t);
  const m = net.vertices.length;
  net.vertices.push({ ...(curved ? mix(inner, outer, t) : mix(a, b, t)), ...(curved && { mirror: "angle" }) });
  const next = net.segments.length;
  net.segments.push({ a: m, b: g.b, ta: curved ? outer : null, tb: curved ? right : null });
  net.segments[s] = { ...g, b: m, ta: curved ? left : null, tb: curved ? inner : null };
  for (const region of net.regions)
    region.loops = region.loops.map((loop) =>
      loop.flatMap(([i, rev]) => (i !== s ? [[i, rev]] : rev ? [[next, true], [s, true]] : [[s, false], [next, false]])),
    );
  return m;
}

/** Removes the segments in `gone`, and every region that ran through one. */
function dropSegments(net, gone) {
  if (!gone.size) return;
  const map = [];
  let k = 0;
  net.segments = net.segments.filter((_, i) => {
    map[i] = gone.has(i) ? -1 : k++;
    return map[i] >= 0;
  });
  net.regions = net.regions
    .filter((r) => r.loops.every((l) => l.every(([s]) => map[s] >= 0)))
    .map((r) => ({ ...r, loops: r.loops.map((l) => l.map(([s, rev]) => [map[s], rev])) }));
}

/** Removes the vertices in `gone` that no segment uses any more. */
function dropVertices(net, gone) {
  const deg = degrees(net);
  const map = [];
  let k = 0;
  net.vertices = net.vertices.filter((_, i) => {
    map[i] = gone.has(i) && !deg[i] ? -1 : k++;
    return map[i] >= 0;
  });
  for (const g of net.segments) {
    g.a = map[g.a];
    g.b = map[g.b];
  }
}

/** Removes segments, and any of their vertices left with no segment at all. */
export function removeSegments(net, ids) {
  const ends = new Set([...ids].flatMap((s) => [net.segments[s].a, net.segments[s].b]));
  dropSegments(net, new Set(ids));
  dropVertices(net, ends);
}

/** Deletes vertices with every segment they touch, and the segments named, as Figma's Delete does. */
export function deleteVertices(net, ids, segments = []) {
  const gone = new Set(ids);
  const segs = new Set(segments);
  net.segments.forEach((g, s) => (gone.has(g.a) || gone.has(g.b)) && segs.add(s));
  const ends = new Set([...segs].flatMap((s) => [net.segments[s].a, net.segments[s].b]));
  dropSegments(net, segs);
  dropVertices(net, new Set([...gone, ...ends]));
}

/**
 * Deletes vertices and joins the two segments each one sat between into one, keeping their outer
 * handles: Figma's Delete and heal. A vertex with other than two segments is just deleted.
 */
export function healVertices(net, ids) {
  const gone = new Set(),
    segs = new Set();
  for (const v of ids) {
    const at = [];
    net.segments.forEach((g, s) => {
      if (segs.has(s)) return;
      if (g.a === v) at.push({ s, end: "a" });
      if (g.b === v) at.push({ s, end: "b" });
    });
    gone.add(v);
    if (at.length !== 2 || at[0].s === at[1].s) {
      for (const { s } of at) segs.add(s);
      continue;
    }
    const [first, second] = at;
    const g1 = net.segments[first.s],
      g2 = net.segments[second.s];
    // The far end of each, and the handle beside it.
    const u = first.end === "a" ? g1.b : g1.a,
      cu = first.end === "a" ? g1.tb : g1.ta;
    const w = second.end === "a" ? g2.b : g2.a,
      cw = second.end === "a" ? g2.tb : g2.ta;
    net.segments[first.s] = { a: u, b: w, ta: cu, tb: cw };
    segs.add(second.s);
    for (const region of net.regions)
      region.loops = region.loops.map((loop) => {
        const i = loop.findIndex(([s]) => s === first.s),
          j = loop.findIndex(([s]) => s === second.s);
        if (i < 0 || j < 0) return loop;
        // Walking u→v→w, the first entry met is the first segment's: the joined one runs forward.
        const forward = (i + 1) % loop.length === j;
        return loop.flatMap(([s, rev], k) => (k === j ? [] : k === i ? [[first.s, !forward]] : [[s, rev]]));
      });
    if (u === w && !cu && !cw) segs.add(first.s);
  }
  const ends = new Set([...segs].flatMap((s) => [net.segments[s].a, net.segments[s].b]));
  dropSegments(net, segs);
  dropVertices(net, new Set([...gone, ...ends]));
}

/** Cuts segment `s` at `t` into two that no longer touch, and answers the two new ends. */
export function cutSegment(net, s, t) {
  const m = splitSegment(net, s, t);
  const second = net.segments.length - 1;
  const m2 = net.vertices.length;
  net.vertices.push({ x: net.vertices[m].x, y: net.vertices[m].y });
  net.segments[second].a = m2;
  dropRegionsThrough(net, new Set([s, second]));
  return [m, m2];
}

/** Gives every segment at vertex `v` but the first a vertex of its own, so they no longer join. */
export function detachVertex(net, v) {
  const ids = [v];
  const touched = new Set();
  let first = true;
  net.segments.forEach((g, s) => {
    for (const end of ["a", "b"]) {
      if (g[end] !== v) continue;
      touched.add(s);
      if (first) {
        first = false;
        continue;
      }
      g[end] = net.vertices.length;
      ids.push(g[end]);
      net.vertices.push({ x: net.vertices[v].x, y: net.vertices[v].y });
    }
  });
  dropRegionsThrough(net, touched);
  return ids;
}

function dropRegionsThrough(net, segs) {
  net.regions = net.regions.filter((r) => !r.loops.some((l) => l.some(([s]) => segs.has(s))));
}

/** Moves vertices, and the handles beside them. */
export function translateVertices(net, ids, delta) {
  for (const v of ids) Object.assign(net.vertices[v], add(net.vertices[v], delta));
  for (const g of net.segments) {
    if (g.ta && ids.has(g.a)) g.ta = add(g.ta, delta);
    if (g.tb && ids.has(g.b)) g.tb = add(g.tb, delta);
  }
}

/**
 * A vertex's mirroring: what it was set to, or read off its handles — opposite and equal is
 * "length", opposite alone is "angle". Only a vertex with two segments mirrors.
 */
export function mirrorOf(net, v) {
  const at = net.segments.flatMap((g, s) => [g.a === v && { s, end: "a" }, g.b === v && { s, end: "b" }].filter(Boolean));
  if (at.length !== 2) return "none";
  if (net.vertices[v].mirror) return net.vertices[v].mirror;
  const p = net.vertices[v];
  const [h1, h2] = at.map(({ s, end }) => net.segments[s]["t" + end]);
  if (!h1 || !h2) return "none";
  const d1 = sub(h1, p),
    d2 = sub(h2, p);
  if (len(add(unit(d1), unit(d2))) > 0.002) return "none";
  return Math.abs(len(d1) - len(d2)) < 0.01 ? "length" : "angle";
}

function partner(net, v, s, end) {
  const at = net.segments.flatMap((g, i) => [g.a === v && { s: i, end: "a" }, g.b === v && { s: i, end: "b" }].filter(Boolean));
  if (at.length !== 2) return null;
  return at.find((h) => h.s !== s || h.end !== end) ?? null;
}

/** Points the handle opposite (`s`, `end`) away from it, as the vertex's mirroring asks. */
function follow(net, s, end, mode) {
  const g = net.segments[s],
    v = g[end],
    p = net.vertices[v],
    h = g["t" + end];
  const other = partner(net, v, s, end);
  if (!other || !h || mode === "none") return;
  const og = net.segments[other.s],
    key = "t" + other.end;
  const away = unit(sub(p, h));
  const length = mode === "length" ? len(sub(h, p)) : og[key] ? len(sub(og[key], p)) : 0;
  if (length) og[key] = add(p, scale(away, length));
}

/**
 * Moves one handle to `dest`. Its partner follows the vertex's mirroring unless `free`, which
 * breaks the mirroring, as ⌥ does in Figma.
 */
export function setHandle(net, s, end, dest, free = false) {
  const v = net.segments[s][end];
  const mode = mirrorOf(net, v);
  net.segments[s]["t" + end] = copy(dest);
  if (free) net.vertices[v].mirror = "none";
  else follow(net, s, end, mode);
}

/** Sets a vertex's mirroring and reshapes its handles to suit, giving a corner handles where it has none. */
export function setMirror(net, v, mode) {
  const at = net.segments.flatMap((g, s) => [g.a === v && { s, end: "a" }, g.b === v && { s, end: "b" }].filter(Boolean));
  if (mode === "none" || at.length !== 2) {
    net.vertices[v].mirror = mode;
    return;
  }
  const p = net.vertices[v];
  const far = at.map(({ s, end }) => net.vertices[net.segments[s][end === "a" ? "b" : "a"]]);
  const handles = at.map(({ s, end }) => net.segments[s]["t" + end]);
  if (!handles[0] && !handles[1]) {
    const dir = unit(sub(far[1], far[0]));
    const a = len(sub(far[0], p)),
      b = len(sub(far[1], p));
    const both = Math.min(a || b, b || a) / 3;
    net.segments[at[0].s]["t" + at[0].end] = sub(p, scale(dir, mode === "length" ? both : a / 3));
    net.segments[at[1].s]["t" + at[1].end] = add(p, scale(dir, mode === "length" ? both : b / 3));
  } else {
    const lead = handles[0] ? 0 : 1,
      other = at[1 - lead];
    if (!handles[1 - lead]) {
      const length = len(sub(far[1 - lead], p)) / 3;
      net.segments[other.s]["t" + other.end] = add(p, scale(unit(sub(far[1 - lead], p)), length));
    }
    follow(net, at[lead].s, at[lead].end, mode);
  }
  net.vertices[v].mirror = mode;
}

/** A corner gets mirrored handles; a vertex with handles loses them and turns sharp. */
export function toggleSmooth(net, v) {
  let had = false;
  for (const g of net.segments)
    for (const end of ["a", "b"])
      if (g[end] === v && g["t" + end]) {
        had = true;
        g["t" + end] = null;
      }
  if (had) delete net.vertices[v].mirror;
  else setMirror(net, v, "length");
}

/**
 * Bends segment `s` so the point at `t` passes through `target`, changing its two control points
 * as little as possible. A straight segment starts from handles a third of the way along, so the
 * curve leaves the line it was. Smooth vertices at either end keep their partner handles in line.
 */
export function bend(net, s, t, target) {
  const g = net.segments[s];
  const modes = [mirrorOf(net, g.a), mirrorOf(net, g.b)];
  const a = net.vertices[g.a],
    b = net.vertices[g.b];
  let c0 = g.ta ?? mix(a, b, 1 / 3),
    c1 = g.tb ?? mix(a, b, 2 / 3);
  t = Math.max(0.05, Math.min(0.95, t));
  const delta = sub(target, cubic(a, c0, c1, b, t));
  const b1 = 3 * (1 - t) ** 2 * t,
    b2 = 3 * (1 - t) * t * t;
  const k = 1 / (b1 * b1 + b2 * b2);
  g.ta = add(c0, scale(delta, b1 * k));
  g.tb = add(c1, scale(delta, b2 * k));
  follow(net, s, "a", modes[0]);
  follow(net, s, "b", modes[1]);
}

/** Pulls mirrored handles out of vertex `v` toward `target`, as Figma's Bend does on a point. */
export function pullHandles(net, v, target) {
  const at = net.segments.flatMap((g, s) => [g.a === v && { s, end: "a" }, g.b === v && { s, end: "b" }].filter(Boolean));
  if (!at.length) return;
  const p = net.vertices[v],
    pull = sub(target, p);
  const far = (h) => net.vertices[net.segments[h.s][h.end === "a" ? "b" : "a"]];
  // The handle pointing the way of the pull goes on the segment heading that way.
  const ranked = [...at].sort((h, k) => dot(sub(far(k), p), pull) - dot(sub(far(h), p), pull));
  net.segments[ranked[0].s]["t" + ranked[0].end] = copy(target);
  if (at.length === 2) {
    net.segments[ranked[1].s]["t" + ranked[1].end] = sub(p, pull);
    net.vertices[v].mirror = "length";
  }
}

/** The segments a drawn polyline comes within `tolerance` of. */
export function segmentsAlong(net, line, tolerance) {
  const hit = new Set();
  const close = (p, a, b) => {
    const ab = sub(b, a),
      t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / (dot(ab, ab) || 1)));
    return len(sub(p, add(a, scale(ab, t)))) <= tolerance;
  };
  net.segments.forEach((_, s) => {
    const poly = flatten(net, s);
    const crosses = poly.some((p, i) => i && line.some((q, j) => j && segmentCross(poly[i - 1], p, line[j - 1], q)));
    const touches = line.some((q) => poly.some((p, i) => i && close(q, poly[i - 1], p)));
    if (crosses || touches) hit.add(s);
  });
  return hit;
}

function segmentCross(a, b, c, d) {
  const r = sub(b, a),
    q = sub(d, c),
    den = r.x * q.y - r.y * q.x;
  if (Math.abs(den) < 1e-12) return null;
  const w = sub(c, a);
  const u = (w.x * q.y - w.y * q.x) / den,
    v = (w.x * r.y - w.y * r.x) / den;
  return u >= 0 && u <= 1 && v >= 0 && v <= 1 ? { u, v } : null;
}

function area(poly) {
  let sum = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i],
      b = poly[(i + 1) % poly.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

function winding(poly, p) {
  let w = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i],
      b = poly[(i + 1) % poly.length];
    const side = (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);
    if (a.y <= p.y) {
      if (b.y > p.y && side > 0) w++;
    } else if (b.y <= p.y && side < 0) w--;
  }
  return w;
}
const inside = (poly, p) => winding(poly, p) !== 0;

function loopPolygon(net, loop) {
  const points = [];
  for (const [s, rev] of loop) {
    const line = flatten(net, s);
    if (rev) line.reverse();
    points.push(...line.slice(0, -1));
  }
  return points;
}

/**
 * Splits every segment where it crosses another, and joins touching ends, so the network's
 * faces are its drawn regions. Figma does the same when its paint bucket fills one.
 */
export function planarize(net) {
  const polys = net.segments.map((_, s) => flatten(net, s));
  const boxes = polys.map((poly) => {
    const xs = poly.map((p) => p.x),
      ys = poly.map((p) => p.y);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  });
  const hits = [];
  const end = 1e-4;
  for (let i = 0; i < polys.length; i++)
    for (let j = i + 1; j < polys.length; j++) {
      const [a, b] = [boxes[i], boxes[j]];
      if (a[0] > b[2] + near || b[0] > a[2] + near || a[1] > b[3] + near || b[1] > a[3] + near) continue;
      for (let m = 1; m < polys[i].length; m++)
        for (let n = 1; n < polys[j].length; n++) {
          const pi = polys[i],
            pj = polys[j];
          const x = segmentCross(pi[m - 1], pi[m], pj[n - 1], pj[n]);
          if (!x) continue;
          let ti = pi[m - 1].t + (pi[m].t - pi[m - 1].t) * x.u,
            tj = pj[n - 1].t + (pj[n].t - pj[n - 1].t) * x.v;
          [ti, tj] = refine(net, i, j, ti, tj);
          const gi = net.segments[i],
            gj = net.segments[j];
          const vi = ti < end ? gi.a : ti > 1 - end ? gi.b : null,
            vj = tj < end ? gj.a : tj > 1 - end ? gj.b : null;
          if (vi !== null && vi === vj) continue;
          const p = pointOn(net, i, ti);
          if (hits.some((h) => h.i === i && h.j === j && len(sub(h.p, p)) < 1e-3)) continue;
          hits.push({ i, j, ti, tj, p });
        }
    }
  if (!hits.length) return net;
  // Split each segment at its crossings, last first, so earlier parameters stay valid on what is left.
  const vertexFor = new Map();
  const at = new Map();
  for (const h of hits) {
    for (const [s, t] of [[h.i, h.ti], [h.j, h.tj]]) {
      if (!at.has(s)) at.set(s, []);
      at.get(s).push(t);
    }
  }
  const original = net.segments.map((g) => ({ a: g.a, b: g.b }));
  for (const [s, ts] of at) {
    const sorted = [...new Set(ts)].sort((x, y) => y - x);
    let span = 1,
      last = null;
    for (const t of sorted) {
      // Three segments crossing at one point give two nearly equal parameters; they share a vertex.
      if (last && last.t - t < 1e-5) vertexFor.set(s + ":" + t, last.v);
      else if (t < end) vertexFor.set(s + ":" + t, original[s].a);
      else if (t > 1 - end) vertexFor.set(s + ":" + t, original[s].b);
      else {
        vertexFor.set(s + ":" + t, splitSegment(net, s, t / span));
        span = t;
      }
      last = { t, v: vertexFor.get(s + ":" + t) };
    }
  }
  // Join each crossing's two vertices into one.
  const parent = net.vertices.map((_, i) => i);
  const find = (v) => (parent[v] === v ? v : (parent[v] = find(parent[v])));
  for (const h of hits) {
    const a = find(vertexFor.get(h.i + ":" + h.ti)),
      b = find(vertexFor.get(h.j + ":" + h.tj));
    // The lower index wins, so a drawn vertex absorbs a split one and keeps its radius and mirroring.
    if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
  }
  net.vertices.forEach((_, v) => {
    const root = find(v);
    if (root === v) return;
    const delta = sub(net.vertices[root], net.vertices[v]);
    translateVertices(net, new Set([v]), delta);
  });
  for (const g of net.segments) {
    g.a = find(g.a);
    g.b = find(g.b);
  }
  const merged = new Set(net.vertices.map((_, v) => v).filter((v) => find(v) !== v));
  dropVertices(net, merged);
  return net;
}

function refine(net, i, j, ti, tj) {
  const ci = controls(net, i),
    cj = controls(net, j);
  for (let n = 0; n < 8; n++) {
    const f = sub(cubic(...ci, ti), cubic(...cj, tj));
    if (len(f) < 1e-9) break;
    const di = derivative(...ci, ti),
      dj = derivative(...cj, tj);
    const det = -di.x * dj.y + dj.x * di.y;
    if (Math.abs(det) < 1e-12) break;
    const si = (-f.x * -dj.y - -dj.x * -f.y) / det,
      sj = (di.x * -f.y - -f.x * di.y) / det;
    const ni = ti + si,
      nj = tj + sj;
    if (ni < -0.01 || ni > 1.01 || nj < -0.01 || nj > 1.01) break;
    [ti, tj] = [Math.max(0, Math.min(1, ni)), Math.max(0, Math.min(1, nj))];
  }
  return [ti, tj];
}

/**
 * The faces of a planar network: each bounded face as a loop with its holes (the outer loops of
 * other pieces drawn inside it), and its polygon for hit tests. A face's loop winds positive
 * and a hole's negative, so nonzero filling leaves holes empty.
 */
export function faces(net) {
  const n = net.segments.length;
  const out = net.vertices.map(() => []);
  const direction = (e) => {
    const s = e >> 1,
      rev = e & 1;
    const [a, c0, c1, b] = controls(net, s);
    const from = rev ? b : a,
      to = rev ? a : b,
      handle = rev ? c1 : c0;
    if (len(sub(handle, from)) > near) return sub(handle, from);
    if (net.segments[s].ta || net.segments[s].tb) return sub(cubic(a, c0, c1, b, rev ? 0.99 : 0.01), from);
    return sub(to, from);
  };
  const angle = [];
  for (let e = 0; e < 2 * n; e++) {
    const g = net.segments[e >> 1];
    out[e & 1 ? g.b : g.a].push(e);
    const d = direction(e);
    angle[e] = Math.atan2(d.y, d.x);
  }
  for (const list of out) list.sort((x, y) => angle[x] - angle[y]);
  const head = (e) => (e & 1 ? net.segments[e >> 1].a : net.segments[e >> 1].b);
  const seen = new Uint8Array(2 * n);
  const traced = [];
  for (let e0 = 0; e0 < 2 * n; e0++) {
    if (seen[e0]) continue;
    const edges = [];
    for (let e = e0; !seen[e]; ) {
      seen[e] = 1;
      edges.push(e);
      const list = out[head(e)],
        i = list.indexOf(e ^ 1);
      e = list[(i - 1 + list.length) % list.length];
    }
    // A spur is walked out and back; it encloses nothing.
    for (let changed = true; changed && edges.length > 2; ) {
      changed = false;
      for (let i = 0; i < edges.length; i++) {
        const j = (i + 1) % edges.length;
        if ((edges[i] ^ 1) === edges[j]) {
          edges.splice(Math.max(i, j), 1);
          edges.splice(Math.min(i, j), 1);
          changed = true;
          break;
        }
      }
    }
    const loop = edges.map((e) => [e >> 1, !!(e & 1)]);
    const polygon = loopPolygon(net, loop);
    traced.push({ loop, polygon, area: area(polygon), edges });
  }
  // Pieces joined through shared vertices; each with a cycle has one outer, negative face.
  const parent = net.vertices.map((_, i) => i);
  const find = (v) => (parent[v] === v ? v : (parent[v] = find(parent[v])));
  for (const g of net.segments) parent[find(g.a)] = find(g.b);
  const piece = (f) => find(net.segments[f.loop[0]?.[0] ?? 0]?.a ?? 0);
  const tiny = 1e-6;
  const bounded = traced.filter((f) => f.loop.length && f.area > tiny);
  const outer = traced.filter((f) => f.loop.length && f.area < -tiny);
  for (const f of bounded) {
    const own = piece(f);
    f.holes = outer.filter((o) => {
      const p = o.polygon[0],
        other = piece(o);
      if (other === own || !inside(f.polygon, p)) return false;
      return !bounded.some((g) => g !== f && piece(g) !== own && piece(g) !== other && g.area < f.area && inside(g.polygon, p));
    });
  }
  return bounded;
}

/** The smallest face holding `p`, or nothing. */
function faceAt(list, p) {
  let best = null;
  for (const f of list) if (inside(f.polygon, p) && !f.holes.some((h) => inside(h.polygon, p)) && (!best || f.area < best.area)) best = f;
  return best;
}

/** A point inside a face and outside its holes, found along a few horizontal lines. */
function interior(face) {
  const polys = [face.polygon, ...face.holes.map((h) => h.polygon)];
  const ys = face.polygon.map((p) => p.y);
  const top = Math.min(...ys),
    bottom = Math.max(...ys);
  let best = null,
    width = 0;
  for (const k of [0.5, 0.3, 0.7, 0.15, 0.85, 0.4, 0.6]) {
    const y = top + (bottom - top) * k;
    const xs = [];
    for (const poly of polys)
      for (let i = 0; i < poly.length; i++) {
        const a = poly[i],
          b = poly[(i + 1) % poly.length];
        if (a.y > y !== b.y > y) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
      }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2)
      if (xs[i + 1] - xs[i] > width) {
        width = xs[i + 1] - xs[i];
        best = { x: (xs[i] + xs[i + 1]) / 2, y };
      }
  }
  return best;
}

const planar = new WeakMap();
/** The network split where it crosses itself, with its faces; cached per network object. */
function planarOf(net) {
  let found = planar.get(net);
  if (!found) {
    const copyNet = planarize(structuredClone({ vertices: net.vertices, segments: net.segments, regions: net.regions }));
    found = { net: copyNet, faces: faces(copyNet) };
    planar.set(net, found);
  }
  return found;
}

/** The path of the region Paint would fill or clear at `p`, for a hover preview. */
export function regionAt(net, p) {
  const { net: flat, faces: list } = planarOf(net);
  const face = faceAt(list, p);
  if (!face) return null;
  const out = [];
  const deg = degrees(flat);
  for (const loop of [face.loop, ...face.holes.map((h) => h.loop)])
    emit(flat, loop.map(([s, rev]) => step(flat, s, rev)), true, deg, out);
  return normalizePath(out.join(" "));
}

/**
 * Fills the region at `p`, or clears it when it is filled, and answers the new network, or
 * nothing where `p` is in no region. Crossings become vertices, and every face is filled or not
 * by what the old fill painted there, so the fill keeps its look apart from the face clicked.
 */
export function paintAt(net, p, rule = "nonzero") {
  const { net: flat, faces: list } = planarOf(net);
  const target = faceAt(list, p);
  if (!target) return null;
  const result = structuredClone(flat);
  const polys = result.regions.flatMap((r) => r.loops.map((l) => loopPolygon(result, l)));
  const filledAt = (q) => {
    const w = polys.reduce((sum, poly) => sum + winding(poly, q), 0);
    return rule === "evenodd" ? w % 2 !== 0 : w !== 0;
  };
  // An open subpath fills as if closed, but bounds no face, so it keeps its own loop.
  const open = result.regions.flatMap((r) =>
    r.loops.filter((l) => l.length && step(result, ...l.at(-1)).to !== step(result, ...l[0]).from),
  );
  result.regions = open.length ? [{ loops: open }] : [];
  for (const face of list) {
    const q = interior(face);
    let filled = !!q && filledAt(q);
    if (face === target) filled = !filled;
    if (filled) result.regions.push({ loops: [face.loop, ...face.holes.map((h) => h.loop)].map((l) => l.map(([s, rev]) => [s, rev])) });
  }
  return result;
}
