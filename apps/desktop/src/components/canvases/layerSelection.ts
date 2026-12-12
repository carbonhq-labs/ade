import { degrees, newLayer, pixels, resolve, usesFlow, type Document, type Layer } from "./document";
import { union, type Bounds, type PageLayers } from "./pageLayers";
import { sizingOf } from "./layoutModel";
import { measureExport } from "./measureExport";

export function selectionRoots(layers: Layer[], tree: PageLayers) {
  const ids = new Set(layers.map(layer => layer.id));
  return layers.filter(layer => {
    for (let parent = layer.parent; parent; parent = tree.byId.get(parent)?.parent ?? null) {
      if (ids.has(parent)) return false;
    }
    return true;
  });
}

function rotatedBounds(box: Bounds, angle: number): Bounds {
  const rad = angle * Math.PI / 180;
  const w = box.w * Math.abs(Math.cos(rad)) + box.h * Math.abs(Math.sin(rad));
  const h = box.w * Math.abs(Math.sin(rad)) + box.h * Math.abs(Math.cos(rad));
  return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

export function wrapLayers(doc: Document, layers: Layer[], boxes: Map<string, Bounds>, kind: "Group" | "Frame") {
  const siblings = new Map<string | null, Layer[]>();
  const ids = new Set(layers.map(l => l.id));
  for (const layer of doc.elements) {
    if (!ids.has(layer.id)) continue;
    const set = siblings.get(layer.parent);
    if (set) set.push(layer);
    else siblings.set(layer.parent, [layer]);
  }
  const before = new Map<string, Layer>();
  const children = new Map<string, Layer>();
  for (const [parent, set] of siblings) {
    let bounds: Bounds | undefined;
    for (const l of set) bounds = union(bounds, rotatedBounds(boxes.get(l.id)!, degrees(resolve(l.style.rotate, doc.tokens))));
    if (!bounds) continue;
    const wrapper = newLayer("Frame", set[0].page, parent, bounds.x, bounds.y);
    wrapper.name = kind;
    wrapper.effects = [];
    // Imported text can inherit typography through several containers.
    for (const key of ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textAlign"]) delete wrapper.style[key];
    wrapper.style.width = Math.max(1, bounds.w) + "px";
    wrapper.style.height = Math.max(1, bounds.h) + "px";
    if (kind === "Group") {
      wrapper.group = true;
      wrapper.style.overflow = "visible";
    }
    before.set(set[0].id, wrapper);
    for (const l of set) {
      const b = boxes.get(l.id)!;
      const style = { ...l.style };
      for (const [axis, size] of [["width", b.w], ["height", b.h]] as const) {
        const original = resolve(style[axis], doc.tokens);
        const hugsContent = sizingOf(l, axis, undefined) === "hug" && (l.kind === "React" || (l.kind === "Text" && axis === "height"));
        if (!hugsContent && (!original?.endsWith("px") || Math.abs(parseFloat(original) - size) > 0.02)) style[axis] = size + "px";
      }
      children.set(l.id, { ...l, parent: wrapper.id, x: b.x - bounds.x, y: b.y - bounds.y, style });
    }
  }
  const elements = doc.elements.flatMap(l => {
    const wrapper = before.get(l.id);
    const child = children.get(l.id) ?? l;
    return wrapper ? [wrapper, child] : [child];
  });
  return { doc: { ...doc, elements }, ids: [...before.values()].map(l => l.id) };
}

export function measureSelection(doc: Document, layers: Layer[], tree: PageLayers, board: HTMLElement) {
  const boxes = new Map<string, Bounds>();
  const roots = new Set<Layer>();
  for (let layer of layers) {
    const w = pixels(resolve(layer.style.width, doc.tokens));
    const h = pixels(resolve(layer.style.height, doc.tokens));
    const parent = layer.parent ? tree.byId.get(layer.parent) : undefined;
    if (Number.isFinite(w) && Number.isFinite(h) && !usesFlow(parent) && !usesFlow(layer)) {
      boxes.set(layer.id, { x: layer.x, y: layer.y, w, h });
      continue;
    }
    while (layer.parent) layer = tree.byId.get(layer.parent)!;
    roots.add(layer);
  }
  if (!roots.size) return boxes;
  const measured = measureExport(doc, [...roots], board, "padding", undefined, layer => {
    if (layer.kind !== "React") return;
    const style: Partial<CSSStyleDeclaration> = {};
    for (const axis of ["width", "height"] as const) {
      if (sizingOf(layer, axis, undefined) !== "hug") continue;
      const el = board.querySelector<HTMLElement>('[data-layer="' + CSS.escape(layer.id) + '"]');
      if (!el) throw Error("Bring the React layer into view so its content can be measured.");
      style[axis] = axis === "width" ? el.offsetWidth + "px" : el.offsetHeight + "px";
    }
    return style;
  });
  const rootLayers = new Map([...roots].map(l => [l.id, l]));
  for (const [id, b] of measured) {
    const root = rootLayers.get(id);
    boxes.set(id, { x: root?.x ?? b.x, y: root?.y ?? b.y, w: b.width, h: b.height });
  }
  return boxes;
}

export function preservesFlow(next: Document, layers: Layer[], tree: PageLayers, board: HTMLElement, before: Map<string, Bounds>) {
  const parents = new Map<string, Layer>();
  for (const layer of layers) {
    const parent = layer.parent && tree.byId.get(layer.parent);
    if (parent && usesFlow(parent)) parents.set(parent.id, parent);
  }
  if (!parents.size) return true;
  const after = measureSelection(next, [...parents.values()], tree, board);
  const same = (a: Bounds | undefined, b: Bounds | undefined) => a && b &&
    Math.abs(a.x - b.x) < 0.1 && Math.abs(a.y - b.y) < 0.1 &&
    Math.abs(a.w - b.w) < 0.1 && Math.abs(a.h - b.h) < 0.1;
  for (const parent of parents.values()) {
    if (!same(before.get(parent.id), after.get(parent.id))) return false;
  }
  for (const child of next.elements) {
    if (!child.parent || !parents.has(child.parent)) continue;
    const expected = before.get(child.id) ?? {
      x: child.x, y: child.y, w: pixels(child.style.width), h: pixels(child.style.height),
    };
    if (!same(expected, after.get(child.id))) return false;
  }
  return true;
}
