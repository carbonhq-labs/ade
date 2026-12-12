import type { CSSProperties } from "react";
import { tokenDefaults, effectTypes, resolve, percent, flowDisplay } from "./model.js";
export * from "./model.js";

export type TokenKind = keyof typeof tokenDefaults;
export type Token = { id: string; kind: TokenKind; name: string; value: string };
export type LayerKind = "Frame" | "Rectangle" | "Text" | "Vector" | "Video" | "React";
export type EffectKind = (typeof effectTypes)[number];
export type GradientStop = { id: string; color: string; at: string };
export type Effect = {
  stops?: GradientStop[];
  id: string;
  kind: EffectKind;
  enabled: boolean;
  fields: Record<string, string>;
};
export type TextRun = { start: number; end: number; style: Record<string, string> };
export type Layer = {
  id: string;
  page: string;
  parent: string | null;
  kind: LayerKind;
  group?: true;
  name: string;
  text: string;
  runs?: TextRun[];
  x: number;
  y: number;
  style: Record<string, string>;
  shape?: import("./shapeTools").CountedShape;
  video?: string;
  poster?: string;
  /** React layers only: one TSX module whose default export is the component. */
  code?: string;
  css?: string;
  path?: import("./vectorPath").VectorPath;
  effects: Effect[];
};
export type InkPoint = [number, number];
export type Stroke = { id: string; points: InkPoint[] };
export type CommentMessage = {
  text: string;
  author: string;
  timestamp: string;
};
export type CommentPin = {
  id: string;
  x: number;
  y: number;
  text: string;
  author?: string | null;
  timestamp?: string | null;
  status?: "open" | "resolved";
  replies?: CommentMessage[];
};

export function commentThreadText(pin: CommentPin) {
  const messages = [pin, ...(pin.replies ?? [])].map(message => {
    const attribution = [message.author ?? "Unknown author", message.timestamp].filter(Boolean).join(" · ");
    return attribution + "\n" + message.text;
  });
  return [`Thread ${pin.id} (${pin.status ?? "open"})`, ...messages].join("\n\n");
}

export type Page = {
  id: string;
  name: string;
  icon?: "flag" | "globe" | "pen";
  background: string;
  opacity?: string;
  strokes?: Stroke[];
  comments?: CommentPin[];
};
export type Document = { version: 1; dividers?: { id: string; index: number }[]; pages: Page[]; elements: Layer[]; tokens: Token[] };

export function degrees(value = "0deg") {
  const n = parseFloat(value) || 0;
  if (value.endsWith("turn")) return n * 360;
  if (value.endsWith("grad")) return n * 0.9;
  if (value.endsWith("rad")) return (n * 180) / Math.PI;
  return n;
}

export function usesFlow(layer?: Layer) {
  return !!flowDisplay(layer?.style.display);
}

function fillPaint(color: string, opacity: string) {
  return opacity === "100%" ? color : `color-mix(in srgb, ${color} ${opacity}, transparent)`;
}

const paintedFills = new Set(["Image", "Linear", "Radial", "Conic"]);

/** A text layer's colour when its only fill is solid, else undefined. */
export function solidTextColor(layer: Layer, tokens: Token[]) {
  const fills = layer.effects.filter((e) => e.enabled && e.kind === "Fill");
  if (layer.kind !== "Text" || fills.length !== 1) return;
  const f = Object.fromEntries(Object.entries(fills[0].fields).map(([k, v]) => [k, resolve(v, tokens)]));
  if (paintedFills.has(f.type)) return;
  return fillPaint(f.color, percent(f.opacity || "100%"));
}

export function layerAppearance(layer: Layer, tokens: Token[]): CSSProperties {
  const css = Object.fromEntries(
    Object.entries(layer.style).map(([k, v]) => [
      k === "borderRadius" ? "--ce-layer-radius" : k,
      resolve(v, tokens),
    ]),
  ) as CSSProperties;
  if (flowDisplay(css.display) === "grid") {
    css.gridTemplateColumns ??= "repeat(3, minmax(0, 1fr))";
    css.alignContent = "start";
  }
  const fills: string[] = [],
    shadows: string[] = [],
    filters: string[] = [],
    backdrop: string[] = [];
  for (const effect of layer.effects.filter((e) => e.enabled)) {
    const f = Object.fromEntries(Object.entries(effect.fields).map(([k, v]) => [k, resolve(v, tokens)]));
    if (layer.kind === "Vector" && !["Filter", "Backdrop filter"].includes(effect.kind)) continue;
    switch (effect.kind) {
      case "Fill":
        {
          const opacity = percent(f.opacity || "100%");
          const paint = (color: string) => fillPaint(color, opacity);
          const stops = [
            paint(f.color) + " " + (f.startAt || "0%"),
            ...(effect.stops ?? []).map((stop) => paint(resolve(stop.color, tokens)) + " " + stop.at),
            paint(f.end) + " " + (f.endAt || "100%"),
          ].join(", ");
          if (f.type === "Image") {
            if (f.image?.startsWith("data:image/")) {
              const image = 'url("' + f.image + '")';
              const source =
                opacity === "100%"
                  ? image
                  : `-webkit-cross-fade(linear-gradient(transparent, transparent), ${image}, ${opacity})`;
              fills.push(source + " center / " + f.fit + " no-repeat");
            }
          } else if (f.type === "Linear") fills.push(`linear-gradient(${f.angle}, ${stops})`);
          else if (f.type === "Radial") fills.push(`radial-gradient(${stops})`);
          else if (f.type === "Conic") fills.push(`conic-gradient(from ${f.angle}, ${stops})`);
          else fills.push(`linear-gradient(${paint(f.color)}, ${paint(f.color)})`);
        }
        break;
      case "Shadow":
      case "Inner shadow":
        shadows.push(
          [effect.kind === "Inner shadow" ? "inset" : "", f.x, f.y, f.blur, f.spread, f.color]
            .join(" ")
            .trim(),
        );
        break;
      case "Filter":
      case "Backdrop filter":
        (effect.kind === "Filter" ? filters : backdrop).push(`${f.type}(${f.amount})`);
        break;
      case "Border": {
        const stroke = `${f.width} ${f.style} ${f.color}`;
        for (const side of ["Top", "Right", "Bottom", "Left"] as const)
          if (!f.sides || f.sides === "All" || f.sides === side) css[`border${side}`] ??= stroke;
        break;
      }
      case "Outline":
        css.outline = `${f.width} ${f.style} ${f.color}`;
        css.outlineOffset = f.offset;
        break;
      case "Text stroke":
        css.WebkitTextStroke = `${f.width} ${f.color}`;
        break;
    }
  }
  if (layer.kind === "Vector") {
    css.pointerEvents = "none";
    for (const key of Object.keys(css))
      if (key.endsWith("Radius") || key === "--ce-layer-radius") Reflect.deleteProperty(css, key);
  }
  css.background = fills.join(", ");
  if (layer.kind === "Text") {
    css.backgroundClip = "text";
    css.WebkitBackgroundClip = "text";
    css.color = "transparent";
    css.whiteSpace = "pre-wrap";
  }
  css.boxShadow = shadows.join(", ");
  css.filter = filters.join(" ");
  css.backdropFilter = css.WebkitBackdropFilter = backdrop.join(" ");
  return css;
}

export function vectorShadowFilter(layer: Layer, tokens: Token[]) {
  return layer.effects.filter(e => e.enabled && e.kind === "Shadow").map(({ fields }) =>
    "drop-shadow(" + ["x", "y", "blur", "color"].map(k => resolve(fields[k], tokens)).join(" ") + ")"
  ).join(" ");
}

export function boardLayerStyle(layer: Layer, tokens: Token[], inFlow: boolean): CSSProperties {
  return {
    ...layerAppearance(layer, tokens),
    position: inFlow ? "relative" : "absolute",
    left: inFlow ? undefined : layer.x,
    top: inFlow ? undefined : layer.y,
    flexShrink: 0,
    boxSizing: "border-box",
  };
}
