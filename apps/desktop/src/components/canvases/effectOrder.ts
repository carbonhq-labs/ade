import type { Effect, Layer } from "./document";

export const strokeStyles = ["solid", "dashed", "dotted", "double", "groove", "ridge", "inset", "outset"];
export const fillTypes = ["Solid", "Linear", "Radial", "Conic", "Image"];
export const percentValue = /^\d+(\.\d+)?%$/;

export function filterUnit(type: string) {
  if (type === "blur") return "px";
  if (type === "hue-rotate") return "deg";
  return type === "drop-shadow" ? "" : "%";
}

/** Moves one item of a group to a new place, writing the group back into the slots it already held. */
export function reorder(effects: Effect[], kinds: readonly string[], from: number, to: number) {
  const slots = effects.flatMap((e, i) => (kinds.includes(e.kind) ? [i] : []));
  const group = slots.map((i) => effects[i]);
  const [moved] = group.splice(from, 1);
  group.splice(to, 0, moved);
  const out = effects.slice();
  slots.forEach((slot, k) => (out[slot] = group[k]));
  return out;
}

export function strokeKinds(layer: Layer) {
  return layer.path ? ["Stroke"] : ["Border", "Outline", ...(layer.kind === "Text" ? ["Text stroke"] : [])];
}

export function effectKinds(layer: Layer) {
  return layer.path ? ["Shadow", "Filter", "Backdrop filter"] : ["Shadow", "Inner shadow", "Filter", "Backdrop filter"];
}
