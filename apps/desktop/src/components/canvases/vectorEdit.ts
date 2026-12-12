import { degrees, newLayer, type Layer } from "./document";
import { parsePath, pathBounds, rebasePath, serializePath, type Point, type PathPoint, type Subpath } from "./vectorPath";
import { stored, toPath, transformNetwork, type Network } from "./vectorNetwork";

export const add = (a: Point, b: Point) => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Point, b: Point) => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (p: Point, k: number) => ({ x: p.x * k, y: p.y * k });
export const length = (p: Point) => Math.hypot(p.x, p.y);
export const unit = (p: Point) => scale(p, 1 / (length(p) || 1));
export const anchor = ({ x, y }: Point): PathPoint => ({
  x,
  y,
  in: null,
  out: null,
});
export const mix = (a: Point, b: Point, t: number) => add(a, scale(sub(b, a), t));
export function rotate(p: Point, angle: number) {
  const r = (angle * Math.PI) / 180;
  return {
    x: p.x * Math.cos(r) - p.y * Math.sin(r),
    y: p.x * Math.sin(r) + p.y * Math.cos(r),
  };
}
export function snap(origin: Point, p: Point) {
  const v = sub(p, origin),
    angle = Math.round(Math.atan2(v.y, v.x) / (Math.PI / 4)) * 45;
  return add(origin, rotate({ x: length(v), y: 0 }, angle));
}
export function translate(p: PathPoint, delta: Point): PathPoint {
  return {
    ...add(p, delta),
    in: p.in && add(p.in, delta),
    out: p.out && add(p.out, delta),
  };
}
export function dragHandle(p: PathPoint, side: "in" | "out", dest: Point, alt: boolean) {
  const other = side === "in" ? "out" : "in",
    old = p[side],
    opposite = p[other];
  const smooth = old && opposite && length(add(unit(sub(old, p)), unit(sub(opposite, p)))) < 0.002;
  if (!alt && smooth && opposite) p[other] = add(p, scale(unit(sub(p, dest)), length(sub(opposite, p))));
  p[side] = dest;
}
export function togglePoint(path: Subpath, i: number) {
  const pts = path.points,
    p = pts[i];
  if (p.in || p.out) {
    p.in = p.out = null;
    return;
  }
  const prev = pts[i - 1] ?? (path.closed ? pts.at(-1)! : p),
    next = pts[i + 1] ?? (path.closed ? pts[0] : p);
  const a = length(sub(prev, p)),
    b = length(sub(next, p));
  const v = scale(unit(sub(next, prev)), Math.min(a || b, b || a) / 3);
  p.in = sub(p, v);
  p.out = add(p, v);
}
export function split(a: PathPoint, b: PathPoint, t: number) {
  if (!a.out && !b.in) return anchor(mix(a, b, t));
  const left = mix(a, a.out ?? a, t),
    mid = mix(a.out ?? a, b.in ?? b, t),
    right = mix(b.in ?? b, b, t);
  const incoming = mix(left, mid, t),
    outgoing = mix(mid, right, t);
  a.out = left;
  b.in = right;
  return { ...mix(incoming, outgoing, t), in: incoming, out: outgoing };
}
/**
 * The layer drawing `paths`, rebased like `networkLayer`. Any network is dropped: `paths` came
 * from `d`, which has lost painted faces and corner radii, so rebuilding one would bake that loss in.
 */
export function editedLayer(layer: Layer, paths: Subpath[]): Layer {
  const { x, y, d, width, height } = rebasePath(serializePath(paths));
  const { network: _, ...path } = layer.path!;
  return moved(layer, { x, y }, { ...path, d, width, height });
}

/**
 * The layer drawing `net`, given in the layer's current path units: the path is rebased to its
 * own bounds and the layer moves by as much, turned by its rotation, so nothing shifts on screen.
 */
export function networkLayer(layer: Layer, net: Network): Layer {
  const { x, y, w, h } = pathBounds(toPath(net).d);
  const { d, network } = stored(transformNetwork(net, [1, 0, 0, 1, -x, -y]));
  return moved(layer, { x, y }, { ...layer.path!, d, network, width: w || 1, height: h || 1 });
}

/** `layer` carrying `path`, whose origin sat at `origin` in the old path's units. */
function moved(layer: Layer, origin: Point, path: NonNullable<Layer["path"]>): Layer {
  const { width, height } = path;
  const half = {
    x: (width - layer.path!.width) / 2,
    y: (height - layer.path!.height) / 2,
  };
  const shift = sub(rotate(add(origin, half), degrees(layer.style.rotate)), half);
  return {
    ...layer,
    ...add(layer, shift),
    shape: undefined,
    path,
    style: { ...layer.style, width: width + "px", height: height + "px" },
  };
}

export function editablePaths(d: string) {
  const paths = parsePath(d);
  // SVG encodes an absent cubic handle as a control point coincident with its anchor.
  for (const path of paths)
    for (const p of path.points)
      for (const side of ["in", "out"] as const) {
        if (p[side]?.x === p.x && p[side]?.y === p.y) p[side] = null;
      }
  return paths;
}

export function drawnVector(page: string, parent: string | null, paths: Subpath[], active: number, pencil: boolean) {
  const layer = newLayer("Vector", page, parent, 0, 0);
  if (!paths[active].closed) layer.effects = layer.effects.filter(e => e.kind !== "Fill");
  if (pencil) layer.effects.find(e => e.kind === "Stroke")!.fields.width = "2px";
  return editedLayer(layer, paths);
}
