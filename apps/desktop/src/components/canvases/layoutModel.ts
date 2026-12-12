import { transformPath } from "./vectorPath.js";
import { hasNetwork, stored, transformNetwork } from "./vectorNetwork.js";
import { degrees, flowDisplay, resolve, type Document, type Layer, type Token } from "./document";

export type Flow = "free" | "vertical" | "horizontal" | "grid";
export type Axis = "width" | "height";
export type Sizing = "fixed" | "hug" | "fill";
export type Place = "start" | "center" | "end";
export type Box = { x: number; y: number; w: number; h: number };
type Style = Record<string, string>;

export const MIN_COLUMNS = 1;
export const MAX_COLUMNS = 64;
const HUG = ["fit-content", "max-content", "min-content", "auto", ""];

/** Which of the four inspector flows a frame's CSS amounts to; reversed flex directions read as their axis. */
export function flowOf(style: Style): Flow {
  const display = flowDisplay(style.display);
  if (display === "grid") return "grid";
  if (display !== "flex") return "free";
  return (style.flexDirection ?? "row").startsWith("column") ? "vertical" : "horizontal";
}

export const inFlow = (flow: Flow | undefined) => !!flow && flow !== "free";

/** Columns written by the Columns field, or undefined for a hand-written track list. */
export function gridColumns(style: Style): number | undefined {
  const m = /^repeat\(\s*(\d+)\s*,\s*minmax\(\s*0(?:px)?\s*,\s*1fr\s*\)\s*\)$/.exec(style.gridTemplateColumns ?? "");
  return m ? Number(m[1]) : undefined;
}

export function columnsValue(n: number) {
  const count = Math.min(MAX_COLUMNS, Math.max(MIN_COLUMNS, Math.round(n)));
  return `repeat(${count}, minmax(0, 1fr))`;
}

/** Folds the CSS keywords that mean start, center or end; anything else (stretch, space-*) has no cell. */
export function placeOf(value: string | undefined): Place | undefined {
  if (!value) return;
  if (["flex-start", "start", "self-start", "left", "top"].includes(value)) return "start";
  if (value === "center") return "center";
  if (["flex-end", "end", "self-end", "right", "bottom"].includes(value)) return "end";
}

const flexPlace = { start: "flex-start", center: "center", end: "flex-end" } as const;
const opposite = { start: "end", center: "center", end: "start" } as const;

/** The two style keys a 3×3 pad column and row write for this flow. */
export function padKeys(flow: Flow): { x: string; y: string } {
  if (flow === "grid") return { x: "justifyItems", y: "alignItems" };
  return flow === "horizontal" ? { x: "justifyContent", y: "alignItems" } : { x: "alignItems", y: "justifyContent" };
}

/**
 * Which pad keys run against the screen. A reversed direction swaps the main axis's flex-start and
 * flex-end, wrap-reverse swaps the cross axis's; `start`, `end` and `center` stay physical.
 */
function reversedKeys(style: Style, flow: Flow): Set<string> {
  const keys = new Set<string>();
  if (flow === "grid") return keys;
  if ((style.flexDirection ?? "").endsWith("-reverse")) keys.add("justifyContent");
  if (style.flexWrap === "wrap-reverse") keys.add("alignItems");
  return keys;
}

/** Whether Gap is Auto: the main axis spreads its children, which the pad then cannot place. */
export function autoGap(style: Style) {
  const flow = flowOf(style);
  return (flow === "horizontal" || flow === "vertical") && style.justifyContent === "space-between";
}

/** The pad's selection, on screen, read without defaults so stretch or space-around select nothing. */
export function padValue(style: Style, flow: Flow): { x?: Place; y?: Place } {
  const keys = padKeys(flow);
  const reversed = reversedKeys(style, flow);
  const read = (key: string) => {
    // Unset justify-content packs to the flex start; unset align-items stretches, which no cell shows.
    const value = style[key] ?? (key === "justifyContent" ? "flex-start" : undefined);
    const place = placeOf(value);
    return place && reversed.has(key) && value?.startsWith("flex-") ? opposite[place] : place;
  };
  return { x: read(keys.x), y: read(keys.y) };
}

/** The patch one on-screen pad cell writes. Auto gap keeps the main axis spread, so only the cross axis moves. */
export function padPatch(style: Style, flow: Flow, x: Place, y: Place): Style {
  const keys = padKeys(flow);
  const reversed = reversedKeys(style, flow);
  const value = (key: string, p: Place) =>
    flow === "grid" ? p : flexPlace[reversed.has(key) ? opposite[p] : p];
  const patch: Style = { [keys.x]: value(keys.x, x), [keys.y]: value(keys.y, y) };
  if (autoGap(style)) delete patch.justifyContent;
  return patch;
}

/** Splits a CSS value on whitespace outside parentheses, so `calc(8px + 2px)` stays one part. */
export function cssParts(value: string | undefined): string[] {
  const parts: string[] = [];
  let depth = 0,
    current = "";
  for (const c of (value ?? "").trim()) {
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(c) && depth === 0) {
      if (current) parts.push(current);
      current = "";
    } else current += c;
  }
  if (current) parts.push(current);
  return parts;
}

/** A shorthand's parts. A token holding several values is opened, since `resolve` reads a token whole. */
function shorthand(value: string | undefined, tokens: Token[]) {
  const parts = cssParts(value);
  if (parts.length === 1 && parts[0].startsWith("@")) {
    const inner = cssParts(resolve(parts[0], tokens));
    if (inner.length > 1) return inner;
  }
  return parts;
}

/** CSS box shorthand as [top, right, bottom, left]. A single-value token binds every side. */
export function sides(value: string | undefined, tokens: Token[] = []): [string, string, string, string] {
  const [t = "0px", r = t, b = t, l = r] = shorthand(value, tokens);
  return [t, r, b, l];
}

/** Shortest shorthand for four sides. A token survives only when it covers all four, since `resolve` reads a whole value. */
export function joinSides([t, r, b, l]: string[], tokens: Token[]): string {
  if (t === r && r === b && b === l) return t;
  const [T, R, B, L] = [t, r, b, l].map((v) => resolve(v, tokens));
  if (T === B && R === L) return T + " " + R;
  if (R === L) return [T, R, B].join(" ");
  return [T, R, B, L].join(" ");
}

/** CSS `gap` as [row, column]. */
export function gaps(value: string | undefined, tokens: Token[] = []): [string, string] {
  const [row = "0px", column = row] = shorthand(value, tokens);
  return [row, column];
}

export function joinGaps([row, column]: string[], tokens: Token[]): string {
  return row === column ? row : resolve(row, tokens) + " " + resolve(column, tokens);
}

/**
 * Fill exists only in a grid, as 100% of the cell. Flex Fill would need per-child flags
 * (flex-grow, align-self) that go stale when the parent's flow changes, so it is left out.
 */
export function sizingOf(layer: Layer, axis: Axis, flow: Flow | undefined): Sizing {
  const value = (layer.style[axis] ?? "").trim();
  if (flow === "grid" && value === "100%") return "fill";
  return HUG.includes(value) ? "hug" : "fixed";
}

/** Rewrites one axis to a sizing mode. `px` is the size Fixed lands on. */
export function withSizing(layer: Layer, axis: Axis, mode: Sizing, px?: number): Layer {
  const style = { ...layer.style };
  if (mode === "fill") style[axis] = "100%";
  else if (mode === "hug") style[axis] = "fit-content";
  else if (px !== undefined && Number.isFinite(px)) style[axis] = Math.max(1, Math.round(px)) + "px";
  else if (HUG.includes(style[axis] ?? "") || style[axis] === "100%") style[axis] = "100px";
  return { ...layer, style };
}

/**
 * The x (or y) that puts a layer's rotated bounding box at the start, center or end of its parent.
 * CSS rotates about the center, so the stored offset is the unrotated box's.
 */
export function alignedOffset(place: Place, parent: number, size: number, cross: number, degrees: number) {
  const r = (degrees * Math.PI) / 180;
  const extent = Math.abs(size * Math.cos(r)) + Math.abs(cross * Math.sin(r));
  const target = place === "start" ? 0 : place === "center" ? (parent - extent) / 2 : parent - extent;
  return Math.round(target + extent / 2 - size / 2);
}

/** Adds a quarter turn (or any angle) and folds the result into 0–360deg. */
export function rotated(value: string | undefined, by: number) {
  const n = (((degrees(value) + by) % 360) + 360) % 360;
  return Number(n.toFixed(2)) + "deg";
}

/**
 * Switches a frame's flow, keeping document order, which is the flow's order and the layer tree's.
 * Leaving a flow writes what the board shows back into the document: children get their measured
 * offsets, and a hugging frame gets its measured size, since absolute children give it none.
 * A box the board has not drawn (culled, offscreen) leaves the document as it was rather than
 * dropping children onto the stale offsets they had before the flow.
 */
export function switchFlow(
  doc: Document,
  frameId: string,
  next: Flow,
  measure: (id: string) => Box | undefined,
): Document {
  const frame = doc.elements.find((l) => l.id === frameId);
  if (!frame) return doc;
  if (flowOf(frame.style) === next) return doc;
  const style = { ...frame.style };
  if (next === "free") style.display = "block";
  else if (next === "grid") {
    style.display = "grid";
    if (!style.gridTemplateColumns || gridColumns(style) === undefined) style.gridTemplateColumns = columnsValue(3);
    // Unset, both mean stretch, which the pad cannot show; a new grid starts at the top left.
    style.justifyItems ??= "start";
    style.alignItems ??= "start";
  } else {
    style.display = "flex";
    const reversed = (style.flexDirection ?? "").endsWith("-reverse");
    style.flexDirection = (next === "horizontal" ? "row" : "column") + (reversed ? "-reverse" : "");
  }
  let updated: Layer = { ...frame, style };
  const boxes = new Map<string, Box>();
  if (next === "free") {
    for (const id of placementIds(doc.elements, frame)) {
      const box = measure(id);
      if (!box) return doc;
      boxes.set(id, box);
    }
    const frameBox = boxes.get(frame.id);
    if (frameBox)
      for (const axis of ["width", "height"] as const)
        if (HUG.includes(style[axis] ?? "")) updated = withSizing(updated, axis, "fixed", axis === "width" ? frameBox.w : frameBox.h);
  }
  const [top, right, bottom, left] = sides(resolve(frame.style.padding, doc.tokens));
  const padded = (value: string) => !/^0(?:\.0+)?(?:px|%|rem|em)?$/.test(value);
  const grid = flowOf(frame.style) === "grid";
  const elements = doc.elements.map((l) => {
    if (l.id === frame.id) return updated;
    const box = boxes.get(l.id);
    if (!box || l.parent !== frame.id) return l;
    const child = { ...l, x: box.x, y: box.y, style: { ...l.style } };
    for (const axis of ["width", "height"] as const) {
      const value = resolve(l.style[axis], doc.tokens) || "auto";
      const paddedAxis = axis === "width" ? padded(left) || padded(right) : padded(top) || padded(bottom);
      if (value === "auto" || ((grid || paddedAxis) && value.includes("%")))
        child.style[axis] = (axis === "width" ? box.w : box.h) + "px";
    }
    return child;
  });
  return { ...doc, elements };
}

/** The boxes leaving a frame's flow needs measured: every child, and the frame when it hugs. */
export function placementIds(elements: Layer[], frame: Layer): string[] {
  const ids = elements.filter((l) => l.parent === frame.id).map((l) => l.id);
  if (HUG.includes(frame.style.width ?? "") || HUG.includes(frame.style.height ?? "")) ids.push(frame.id);
  return ids;
}

export function flipVector(l: Layer, horizontal: boolean): Layer {
  if (!l.path) return l;
  const angle = -degrees(l.style.rotate);
  // Regular stars and polygons are horizontally symmetric. Keep their generated path editable.
  if (l.shape) return { ...l, style: { ...l.style, rotate: rotated("0deg", angle + (horizontal ? 0 : 180)) } };
  const { d, width, height, network } = l.path;
  const matrix: [number, number, number, number, number, number] = horizontal ? [-1, 0, 0, 1, width, 0] : [1, 0, 0, -1, 0, height];
  const path = network && hasNetwork(l.path)
    ? { ...l.path, ...stored(transformNetwork(network, matrix)) }
    : { ...l.path, d: transformPath(d, matrix) };
  return { ...l, style: { ...l.style, rotate: rotated("0deg", angle) }, path };
}

export function gapPatch(style: Style, tokens: Token[], index: 0 | 1, value: string): Style {
  if (value.toLowerCase() === "auto") return { justifyContent: "space-between" };
  const flow = flowOf(style);
  const next = gaps(style.gap, tokens);
  next[index] = value;
  const single = flow !== "grid" && (!style.flexWrap || style.flexWrap === "nowrap");
  return {
    gap: single ? value : joinGaps(next, tokens),
    ...(autoGap(style) && index === (flow === "horizontal" ? 1 : 0) ? { justifyContent: "flex-start" } : {}),
  };
}

export function paddingPatch(style: Style, tokens: Token[], which: number[], value: string): Style {
  const next = sides(style.padding, tokens);
  for (const i of which) next[i] = value;
  return { padding: joinSides(next, tokens) };
}
