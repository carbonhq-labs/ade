import { degrees, resolve, usesFlow, type Layer, type Token } from "../document";
import { union, type Bounds } from "../pageLayers";

export type Area = { left: number; top: number; right: number; bottom: number };

export function intersects(bounds: Bounds | undefined, area: Area) {
  return !bounds || (bounds.x <= area.right && bounds.y <= area.bottom &&
    bounds.x + bounds.w >= area.left && bounds.y + bounds.h >= area.top);
}

const px = /^-?(?:\d*\.)?\d+px$/;
const angle = /^-?(?:\d*\.)?\d+(?:deg|grad|rad|turn)$/;

/** Bounds in the layer's parent coordinates. An unknown bound keeps that subtree drawn. */
export function paintBounds(layer: Layer, children: Map<string | null, Layer[]>, tokens: Token[]): Bounds | undefined {
  const width = resolve(layer.style.width, tokens), height = resolve(layer.style.height, tokens);
  if (!px.test(width) || !px.test(height)) return;
  const w = Math.max(0, parseFloat(width)), h = Math.max(0, parseFloat(height));
  const overflow = resolve(layer.style.overflow, tokens) ?? "visible";
  const clipped = ["hidden", "clip", "auto", "scroll"].includes(overflow);
  let padding = 0;
  for (const effect of layer.effects) {
    if (!effect.enabled || ["Fill", "Inner shadow", "Backdrop filter"].includes(effect.kind)) continue;
    if (effect.kind !== "Stroke" || !layer.path) return;
    if (clipped) continue;
    const stroke = resolve(effect.fields.width, tokens);
    if (!/^(?:\d*\.)?\d+(?:px)?$/.test(stroke)) return;
    padding = Math.max(padding, 4 * parseFloat(stroke) * Math.max(w / layer.path.width, h / layer.path.height));
  }
  let bounds: Bounds = { x: -padding, y: -padding, w: w + 2 * padding, h: h + 2 * padding };
  if (!clipped) {
    if (layer.kind === "Text" || layer.kind === "React") return;
    for (const child of children.get(layer.id) ?? []) {
      if (usesFlow(layer)) return;
      const box = paintBounds(child, children, tokens);
      if (!box) return;
      bounds = union(bounds, box);
    }
  }
  const rotate = resolve(layer.style.rotate, tokens);
  if (!rotate || rotate === "none" || rotate === "0deg") return { ...bounds, x: bounds.x + layer.x, y: bounds.y + layer.y };
  if (!angle.test(rotate)) return;
  const turn = degrees(rotate) * Math.PI / 180;
  const cos = Math.cos(turn), sin = Math.sin(turn);
  const dx = bounds.x + bounds.w / 2 - w / 2, dy = bounds.y + bounds.h / 2 - h / 2;
  const rw = Math.abs(bounds.w * cos) + Math.abs(bounds.h * sin);
  const rh = Math.abs(bounds.w * sin) + Math.abs(bounds.h * cos);
  return { x: layer.x + w / 2 + dx * cos - dy * sin - rw / 2, y: layer.y + h / 2 + dx * sin + dy * cos - rh / 2, w: rw, h: rh };
}
