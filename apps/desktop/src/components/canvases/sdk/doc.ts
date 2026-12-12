import { newLayer, pixels, uid, usesFlow, type Document, type Layer, type LayerKind } from "@/components/canvases/document";
import { isShapeTool, newShape, type ShapeTool } from "@/components/canvases/shapeTools";
import { resizePath } from "@/components/canvases/vectorPath.js";

export type Point = { x: number; y: number };
export type Box = Point & { width: number; height: number };
export type Row = { key: string; depth: number };

/** Layers on a page, keyed by parent, in paint order. */
export function childrenOf(doc: Document, page: string) {
  const map = new Map<string | null, Layer[]>();
  for (const layer of doc.elements) {
    if (layer.page !== page) continue;
    const list = map.get(layer.parent);
    if (list) list.push(layer);
    else map.set(layer.parent, [layer]);
  }
  return map;
}

/** The layers panel's rows: depth-first, in paint order, as the real editor lists them. */
export function rowsOf(doc: Document, page: string): Row[] {
  const children = childrenOf(doc, page);
  const rows: Row[] = [];
  const visit = (parent: string | null, depth: number) => {
    for (const layer of children.get(parent) ?? []) {
      rows.push({ key: layer.id, depth });
      visit(layer.id, depth + 1);
    }
  };
  visit(null, 0);
  return rows;
}

/** A row as the layers panel draws it: whether it has children to fold, and whether they show. */
export type ShownRow = Row & { parent: boolean; open: boolean };

/**
 * The rows left showing once closed layers hide what is under them. `moving` is the block a drag
 * holds, which shows wherever it is carried, even inside a closed frame: its row must keep an
 * element, or the drag loses it.
 */
export function shownRows(rows: readonly Row[], open: ReadonlySet<string>, moving: readonly string[] = []): ShownRow[] {
  const out: ShownRow[] = [];
  const carried = new Set(moving);
  // Rows deeper than `hideBelow` sit inside a closed layer. The moving block hides by its own
  // folds alone, so the depth outside it waits in `outside` until the block ends.
  let hideBelow = Infinity,
    outside = Infinity,
    inBlock = false;
  rows.forEach((r, i) => {
    if (carried.has(r.key) !== inBlock) {
      inBlock = !inBlock;
      [hideBelow, outside] = inBlock ? [Infinity, hideBelow] : [outside, Infinity];
    }
    if (r.depth > hideBelow) return;
    hideBelow = Infinity;
    const parent = (rows[i + 1]?.depth ?? -1) > r.depth;
    const shown = parent && open.has(r.key);
    out.push({ ...r, parent, open: shown });
    if (parent && !shown) hideBelow = r.depth;
  });
  return out;
}

const indexes = new WeakMap<Layer[], Map<string, Layer>>();

/**
 * The document's layers by id, built once per document. Every layer asks for its parent and
 * every store change asks for a layer's kind, so a fresh map each time cost n² on a big page.
 */
export function byId(doc: Document): ReadonlyMap<string, Layer> {
  let index = indexes.get(doc.elements);
  if (!index) indexes.set(doc.elements, (index = new Map(doc.elements.map((l) => [l.id, l]))));
  return index;
}

/** Where a layer's parent puts its origin, in page coordinates. Flow children are skipped: the browser places them. */
export function originOf(doc: Document, id: string): Point {
  const layers = byId(doc);
  let x = 0,
    y = 0;
  for (let parent = layers.get(id)?.parent; parent; parent = layers.get(parent)?.parent) {
    const layer = layers.get(parent)!;
    x += layer.x;
    y += layer.y;
  }
  return { x, y };
}

export function ancestorsOf(doc: Document, id: string): string[] {
  const layers = byId(doc);
  const out: string[] = [];
  for (let parent = layers.get(id)?.parent; parent; parent = layers.get(parent)?.parent) out.push(parent);
  return out;
}

/** Drops keys whose ancestor is also listed, so a frame and its child never move twice. */
export function topmost(doc: Document, keys: string[]) {
  const set = new Set(keys);
  return keys.filter((k) => !ancestorsOf(doc, k).some((a) => set.has(a)));
}

export function inFlow(doc: Document, layer: Layer) {
  return !!layer.parent && usesFlow(byId(doc).get(layer.parent));
}

const px = (value: string | undefined) => (value?.trim().endsWith("px") ? pixels(value) : null);

/** A layer's box. Sizes the document leaves to CSS (`fit-content`) come from what the board measured. */
export function boxOf(layer: Layer, measured?: { width: number; height: number }): Box {
  return {
    x: layer.x,
    y: layer.y,
    width: px(layer.style.width) ?? measured?.width ?? 0,
    height: px(layer.style.height) ?? measured?.height ?? 0,
  };
}

export function sized(layer: Layer, axis: "width" | "height") {
  return px(layer.style[axis]) !== null;
}

export function update(doc: Document, id: string, patch: (layer: Layer) => Layer): Document {
  return { ...doc, elements: doc.elements.map((l) => (l.id === id ? patch(l) : l)) };
}

export function withPositions(doc: Document, positions: Record<string, Point>): Document {
  return {
    ...doc,
    elements: doc.elements.map((l) => {
      const p = positions[l.id];
      return p && (p.x !== l.x || p.y !== l.y) ? { ...l, x: Math.round(p.x), y: Math.round(p.y) } : l;
    }),
  };
}

export function withBoxes(doc: Document, boxes: Record<string, Box>): Document {
  return {
    ...doc,
    elements: doc.elements.map((l) => {
      const b = boxes[l.id];
      if (!b) return l;
      const width = Math.round(b.width) + "px",
        height = Math.round(b.height) + "px";
      if (b.x === l.x && b.y === l.y && width === l.style.width && height === l.style.height) return l;
      return { ...l, x: Math.round(b.x), y: Math.round(b.y), style: { ...l.style, width, height } };
    }),
  };
}

/** The one layer selected, or none when there are several or none. */
export function soleLayer(doc: Document, selected: string[]): Layer | undefined {
  return selected.length === 1 ? byId(doc).get(selected[0]) : undefined;
}

/**
 * Resizes the path of every vector whose box an edit changed, so the drawing scales with the
 * box. The loader refuses a vector whose path disagrees with its layer's size, so a resize that
 * left the path alone saved a file that would not open again. Layers `base` already held are skipped.
 */
export function fitPaths(next: Document, base: Document): Document {
  let changed = false;
  // By position, not a set of the old layers: building one cost a walk of the page per edit.
  // A layer that moved position is only re-measured, which leaves it alone when it fits.
  const elements = next.elements.map((l, i) => {
    if (!l.path || l === base.elements[i]) return l;
    const width = pixels(l.style.width),
      height = pixels(l.style.height);
    if (!(width > 0) || !(height > 0) || (width === l.path.width && height === l.path.height)) return l;
    changed = true;
    return { ...l, path: resizePath(l.path, width, height) };
  });
  return changed ? { ...next, elements } : next;
}

export function subtree(doc: Document, ids: string[]) {
  const out = new Set(ids);
  for (let grew = true; grew; ) {
    grew = false;
    for (const l of doc.elements)
      if (l.parent && out.has(l.parent) && !out.has(l.id)) {
        out.add(l.id);
        grew = true;
      }
  }
  return out;
}

export function remove(doc: Document, ids: string[]): Document {
  const gone = subtree(doc, ids);
  return { ...doc, elements: doc.elements.filter((l) => !gone.has(l.id)) };
}

/** Copies each layer with its children, offset by 16px, placed right after the original. */
export function duplicate(doc: Document, ids: string[]): { doc: Document; copies: string[] } {
  const copies: string[] = [];
  let elements = doc.elements;
  for (const id of topmost(doc, ids)) {
    const family = subtree({ ...doc, elements }, [id]);
    const fresh = new Map([...family].map((k) => [k, uid()]));
    const cloned = elements
      .filter((l) => family.has(l.id))
      .map((l) => ({
        ...structuredClone(l),
        id: fresh.get(l.id)!,
        parent: l.id === id ? l.parent : fresh.get(l.parent!)!,
        ...(l.id === id && { x: l.x + 16, y: l.y + 16, name: l.name + " copy" }),
      }));
    const last = elements.reduce((at, l, i) => (family.has(l.id) ? i : at), -1);
    elements = [...elements.slice(0, last + 1), ...cloned, ...elements.slice(last + 1)];
    copies.push(fresh.get(id)!);
  }
  return { doc: { ...doc, elements }, copies };
}

/**
 * Moves a layer under a new parent at `index` among its siblings. Keeps it where it
 * was on the page, since the tree changes nesting, not position.
 */
export function reparent(doc: Document, id: string, parent: string | null, index: number): Document {
  const layer = byId(doc).get(id)!;
  const before = originOf(doc, id);
  const family = subtree(doc, [id]);
  const moving = doc.elements.filter((l) => family.has(l.id));
  const rest = doc.elements.filter((l) => !family.has(l.id));
  const probe = { ...doc, elements: rest };
  const after = parent ? (() => {
    const o = originOf(probe, parent);
    const p = byId(probe).get(parent)!;
    return { x: o.x + p.x, y: o.y + p.y };
  })() : { x: 0, y: 0 };
  moving[0] = { ...layer, parent, x: layer.x + before.x - after.x, y: layer.y + before.y - after.y };
  const siblings = rest.filter((l) => l.page === layer.page && l.parent === parent);
  // Paint order only counts among siblings, so landing beside them is enough.
  const last = siblings.at(-1);
  const at = index < siblings.length ? rest.indexOf(siblings[index]) : last ? rest.indexOf(last) + 1 : rest.length;
  return { ...doc, elements: [...rest.slice(0, at), ...moving, ...rest.slice(at)] };
}

/** The topmost frame on the page holding a point, which a new layer made there goes into. */
function hostAt(doc: Document, page: string, at: Point) {
  const frames = doc.elements.filter((l) => l.page === page && l.kind === "Frame" && !l.parent);
  return [...frames].reverse().find((f) => {
    const b = boxOf(f);
    return at.x >= b.x && at.y >= b.y && at.x <= b.x + b.width && at.y <= b.y + b.height;
  });
}

/**
 * A layer made by a drawing tool pressed at `at`: the default size on a click, or `size` when
 * dragged, which may point any way. Shapes are vectors, named after the tool.
 */
export function drawnLayer(doc: Document, page: string, tool: "Frame" | "Rectangle" | "Text" | ShapeTool, at: Point, size?: Point): Layer {
  if (!isShapeTool(tool)) {
    const layer = place(doc, page, tool, at, size);
    if (size) {
      layer.style.width = Math.max(1, Math.abs(size.x)) + "px";
      layer.style.height = Math.max(1, Math.abs(size.y)) + "px";
    }
    return layer;
  }
  const host = hostAt(doc, page, at);
  const layer = newShape(tool, page, host?.id ?? null, { x: at.x - (host?.x ?? 0), y: at.y - (host?.y ?? 0) }, size);
  layer.name = `${tool} ${doc.elements.filter((l) => l.name.startsWith(tool + " ")).length + 1}`;
  return layer;
}

/** A new layer at a page point, inside the topmost frame under it; `size` is a drag, which may point up or left. */
export function place(doc: Document, page: string, kind: LayerKind, at: Point, size?: Point): Layer {
  const host = hostAt(doc, page, at);
  // A drag up or left starts the layer where it ended.
  if (size) at = { x: at.x + Math.min(0, size.x), y: at.y + Math.min(0, size.y) };
  const layer = newLayer(kind, page, host?.id ?? null, Math.round(at.x - (host?.x ?? 0)), Math.round(at.y - (host?.y ?? 0)));
  const count = doc.elements.filter((l) => l.kind === kind).length + 1;
  layer.name = `${kind} ${count}`;
  return layer;
}
