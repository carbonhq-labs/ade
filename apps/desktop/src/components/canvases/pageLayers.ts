import type { Layer } from "./document";

export type Bounds = { x: number; y: number; w: number; h: number };
export type PageLayers = {
  byId: ReadonlyMap<string, Layer>;
  children: ReadonlyMap<string | null, Layer[]>;
};

export function pageLayers(elements: Layer[], page: string | undefined): PageLayers {
  const byId = new Map<string, Layer>();
  const children = new Map<string | null, Layer[]>();
  for (const layer of elements) {
    if (layer.page !== page) continue;
    byId.set(layer.id, layer);
    const siblings = children.get(layer.parent);
    if (siblings) siblings.push(layer);
    else children.set(layer.parent, [layer]);
  }
  return { byId, children };
}

export function union(a: Bounds | undefined, b: Bounds): Bounds {
  if (!a) return b;
  const x = Math.min(a.x, b.x),
    y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}
