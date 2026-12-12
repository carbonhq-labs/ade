// The CSS a layer reads as in `export-jsx`, and the way `layer html` reads that CSS back into
// fills, shadows, borders and filters. Both directions live here so a round trip stays lossless.
import { embeddedImage, filterDefaults, localCssValue, newEffect, newLayer, percent, resolve, uid } from "./model.js";

const escapeName = (name) => name.replace(/[^\w-]/gu, (c) => "\\" + c.codePointAt(0).toString(16) + " ");

/** CSS variable names shared by export and import. The alias prefix is reserved for token ids. */
export function tokenVariables(tokens) {
  const names = tokens.map((token) => token.name.replace(/^--/, ""));
  const counts = new Map();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return new Map(tokens.map((token, i) => {
    const name = names[i];
    const alias = !name || counts.get(name) > 1 || name.startsWith("carbon-token-");
    return [token.id, "--" + escapeName(alias ? "carbon-token-" + token.id : name)];
  }));
}

/** Splits on `separator` outside parentheses and quotes; a space separator splits on any whitespace. */
export function splitTop(value, separator = ",") {
  const parts = [];
  let depth = 0, quote = null, start = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === "\\") { i++; continue; }
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (!depth && (separator === " " ? /\s/.test(c) : c === separator)) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts.map((p) => p.trim()).filter(Boolean);
}

/** The one solid paint a layer's fills reduce to, or null when they need a gradient or an image. */
function solidPaint(layer, tokens) {
  const fills = layer.effects.filter((e) => e.enabled && e.kind === "Fill");
  if (fills.length !== 1 || ["Linear", "Radial", "Conic", "Image"].includes(fills[0].fields.type)) return null;
  const color = resolve(fills[0].fields.color, tokens);
  const opacity = percent(resolve(fills[0].fields.opacity || "100%", tokens));
  return opacity === "100%" ? color : `color-mix(in srgb, ${color} ${opacity}, transparent)`;
}

/** Tidies a board style into code: a single solid fill as a color, no empty values, one border shorthand. */
export function codeStyle(layer, tokens, boardStyle) {
  const style = { ...boardStyle };
  const solid = solidPaint(layer, tokens);
  if (solid !== null && layer.kind === "Text") {
    delete style.background;
    delete style.backgroundClip;
    delete style.WebkitBackgroundClip;
    style.color = solid;
  } else if (layer.kind === "Text" && !style.background) {
    style.background = "none";
  } else if (solid !== null && layer.kind !== "Vector") style.background = solid;
  if (style.WebkitBackdropFilter === style.backdropFilter) delete style.WebkitBackdropFilter;
  const sides = ["borderTop", "borderRight", "borderBottom", "borderLeft"].map((k) => style[k]);
  if (sides[0] && sides.every((s) => s === sides[0])) {
    for (const k of ["borderTop", "borderRight", "borderBottom", "borderLeft"]) delete style[k];
    style.border = sides[0];
  }
  for (const [k, v] of Object.entries(style)) if (v === "" || v === undefined || v === null) delete style[k];
  // A stored default that is also CSS's initial value says nothing, and `layer html` reads its
  // absence back as the same default. Inherited properties stay, since a parent may set them.
  const defaults = newLayer(layer.kind, "", null, 0, 0).style;
  const flows = ["flex", "inline-flex", "grid", "inline-grid"].includes(style.display);
  for (const k of Object.keys(style)) {
    if (style[k] !== defaults[k]) continue;
    if (initial.has(k) || (k === "overflow" && style[k] === "visible") || (layer.kind !== "Frame" && !flows && flowOnly.has(k)))
      delete style[k];
  }
  return style;
}

const initial = new Set(["rotate", "opacity", "mixBlendMode", "borderRadius", "gap", "padding"]);
const flowOnly = new Set(["flexDirection", "alignItems", "justifyContent", "flexWrap", "gridTemplateColumns", "justifyItems"]);

const lengthPattern = /^-?(?:\d*\.)?\d+(?:px|em|rem|%|pt|vw|vh)?$/i;
const borderStyles = new Set(["none", "hidden", "dotted", "dashed", "solid", "double", "groove", "ridge", "inset", "outset"]);
const sideNames = { borderTop: "Top", borderRight: "Right", borderBottom: "Bottom", borderLeft: "Left" };
// What the board adds for layout and what code export keeps for fidelity; reading it back changes nothing.
const boardOnly = new Set(["flexShrink", "boxSizing", "whiteSpace", "alignContent", "pointerEvents", "backgroundClip", "WebkitBackgroundClip", "WebkitBackdropFilter"]);

function effectFields(effect) {
  switch (effect.kind) {
    case "Fill":
      switch (effect.fields.type) {
        case "Image": return ["type", "opacity", "image", "fit"];
        case "Radial": return ["type", "opacity", "color", "startAt", "end", "endAt"];
        case "Linear":
        case "Conic": return ["type", "opacity", "color", "startAt", "end", "endAt", "angle"];
        default: return ["type", "opacity", "color"];
      }
    case "Border": return ["color", "width", "style", "sides"];
    case "Outline": return ["color", "width", "style", "offset"];
    case "Text stroke": return ["color", "width"];
    case "Shadow":
    case "Inner shadow": return ["x", "y", "blur", "spread", "color"];
    default: return Object.keys(effect.fields);
  }
}

const stopValues = (stops = []) => stops.map(({ color, at }) => [color, at]);
const sameStops = (a, b) => JSON.stringify(stopValues(a)) === JSON.stringify(stopValues(b));

/** Reapplies the parsed CSS to the enabled effects it represents, in their saved order. */
export function reconcileEffects(previous, exported, parsed) {
  const kinds = new Set([...exported, ...parsed].map((e) => e.kind));
  const updates = new Map([...kinds].map((kind) => [kind, {
    before: exported.filter((e) => e.kind === kind),
    after: parsed.filter((e) => e.kind === kind),
    index: 0,
  }]));
  const effects = previous.flatMap((effect) => {
    const change = updates.get(effect.kind);
    if (!effect.enabled || !change) return [effect];
    const i = change.index++;
    const before = change.before[i], after = change.after[i];
    // CSS can collapse several borders or outlines into one declaration.
    if (!after) return before ? [] : [effect];
    const fields = { ...effect.fields };
    for (const key of effectFields(after)) {
      if (before?.fields[key] !== after.fields[key]) fields[key] = after.fields[key];
    }
    const next = { ...effect, fields };
    if (after.stops && (!sameStops(before?.stops, after.stops) || (!before?.stops && effect.stops?.length))) {
      next.stops = after.stops.map((stop, i) => ({ ...stop, id: effect.stops?.[i]?.id ?? stop.id }));
    }
    return [next];
  });
  const unclaimed = new Map([...updates].map(([kind, { index }]) => [kind, index]));
  for (const effect of parsed) {
    const remaining = unclaimed.get(effect.kind) ?? 0;
    if (remaining > 0) unclaimed.set(effect.kind, remaining - 1);
    else effects.push(effect);
  }
  return effects;
}

/**
 * Reads CSS declarations into a layer's position and effects, returning the declarations left
 * for plain style. `field` turns a value into a stored field: `var(--name)` becomes a token reference.
 */
export function readEffects(layer, declarations, { field, supports = () => true, tokenKind = () => null }) {
  const rest = [];
  const fills = [], shadows = [], filters = [], backdrops = [], borders = [];
  let outline = null, outlineOffset = null, stroke = null, color = null, background = null;
  const opacity = (value) => {
    if (!value) return "100%";
    if (/^var\(/.test(value) && tokenKind(value) !== "Opacity") throw Error("Paint opacity requires an Opacity token.");
    return field(value);
  };
  const paint = (value) => {
    const mixed = /^color-mix\(\s*in srgb\s*,\s*(.+?)\s+([\d.]+%|var\([\s\S]+\))\s*,\s*transparent\s*\)$/i.exec(value);
    const color = mixed ? mixed[1] : value;
    if (/^var\(/.test(color) && tokenKind(color) !== "Color") throw Error("Paint color requires a Color token.");
    if (!supports("color", resolveVar(color))) throw Error("Unsupported color: " + value);
    return { color: field(color), opacity: opacity(mixed?.[2]) };
  };
  const resolveVar = (value) => (/^var\(/.test(value) ? "red" : value);
  const isLength = (token) => lengthPattern.test(token) || (/^var\(/.test(token) && tokenKind(token) !== "Color");

  function stopsOf(args) {
    const stops = args.map((arg) => {
      const parts = splitTop(arg, " ");
      const at = parts.length > 1 && lengthPattern.test(parts.at(-1)) ? parts.pop() : null;
      return { ...paint(parts.join(" ")), at, placed: at !== null };
    });
    if (stops.length < 2) throw Error("A gradient needs at least two color stops.");
    stops.forEach((s, n) => (s.at ??= Math.round((n / (stops.length - 1)) * 10000) / 100 + "%"));
    return stops;
  }
  function gradient(type, stops, angle) {
    const fill = newEffect("Fill");
    const first = stops[0], last = stops.at(-1);
    Object.assign(fill.fields, { type, angle, color: first.color, startAt: first.at, end: last.color, endAt: last.at, opacity: first.opacity });
    fill.stops = stops.slice(1, -1).map((s) => ({ id: uid(), color: s.color, at: s.at }));
    return fill;
  }
  const sideAngles = { "to top": "0deg", "to right": "90deg", "to bottom": "180deg", "to left": "270deg" };
  function backgroundLayer(source) {
    const fade = /^-webkit-cross-fade\(\s*linear-gradient\(\s*transparent\s*,\s*transparent\s*\)\s*,\s*(url\([\s\S]+\))\s*,\s*([\d.]+%|var\([\s\S]+?\))\s*\)([\s\S]*)$/i.exec(source);
    const image = /^url\(\s*(["']?)([^"')\s]+)\1\s*\)([\s\S]*)$/i.exec(fade ? fade[1] + fade[3] : source);
    if (image) {
      if (!embeddedImage.test(image[2])) throw Error("Background images must be embedded PNG, JPEG, GIF or WebP data URLs.");
      const placement = image[3].trim();
      const fit = /^center\s*\/\s*(.+?)\s+no-repeat$/i.exec(placement)?.[1] ?? (placement ? null : "cover");
      if (!fit || !localCssValue(fit)) throw Error("Place a background image with center / cover no-repeat.");
      const fill = newEffect("Fill");
      Object.assign(fill.fields, { type: "Image", image: image[2], fit, opacity: opacity(fade?.[2]) });
      return fill;
    }
    const fn = /^(linear|radial|conic)-gradient\(([\s\S]*)\)$/i.exec(source);
    if (!fn) {
      const fill = newEffect("Fill");
      Object.assign(fill.fields, { type: "Solid", ...paint(source) });
      return fill;
    }
    const args = splitTop(fn[2]);
    const kind = fn[1].toLowerCase();
    if (kind === "linear") {
      let angle = null;
      if (/^-?[\d.]+(?:deg|turn|rad|grad)$/i.test(args[0])) angle = args.shift();
      else if (/^to\s/i.test(args[0])) {
        angle = sideAngles[args.shift().toLowerCase().replace(/\s+/g, " ")];
        if (!angle) throw Error("Use an angle in degrees for a diagonal gradient.");
      }
      const stops = stopsOf(args);
      // The board draws a solid fill as a two-stop gradient of one color, so that reads back as solid.
      const [a, b] = stops;
      if (angle === null && stops.length === 2 && !a.placed && !b.placed && a.color === b.color && a.opacity === b.opacity) {
        const fill = newEffect("Fill");
        Object.assign(fill.fields, { type: "Solid", color: stops[0].color, opacity: stops[0].opacity });
        return fill;
      }
      return gradient("Linear", stops, angle ?? "180deg");
    }
    if (kind === "conic") {
      const from = /^from\s+(\S+)$/i.exec(args[0] ?? "");
      if (from) args.shift();
      return gradient("Conic", stopsOf(args), from?.[1] ?? "0deg");
    }
    if (/^(?:circle|ellipse|closest|farthest|at\s)/i.test(args[0] ?? "")) throw Error("Use radial-gradient with color stops alone.");
    return gradient("Radial", stopsOf(args), "90deg");
  }
  function line(value, kind, extra = {}) {
    const effect = newEffect(kind);
    const parts = splitTop(value, " ");
    const width = parts.find((p) => isLength(p)), style = parts.find((p) => borderStyles.has(p.toLowerCase()));
    const rest = parts.filter((p) => p !== width && p !== style);
    Object.assign(effect.fields, { width: field(width ?? "1px"), style: style ?? "solid", ...extra });
    if (rest.length) effect.fields.color = paint(rest.join(" ")).color;
    return effect;
  }

  for (const { key, css, value } of declarations) {
    if (boardOnly.has(key)) continue;
    if (key === "position") {
      if (!["absolute", "relative"].includes(value)) throw Error("Use position absolute or relative.");
    } else if (key === "left" || key === "top") {
      const n = /^(-?(?:\d*\.)?\d+)(?:px)?$/.exec(value);
      if (!n) throw Error("Place a layer with left and top in pixels.");
      layer[key === "left" ? "x" : "y"] = Number(n[1]);
    } else if (key === "background" || key === "backgroundColor" || key === "backgroundImage") background = value;
    else if (key === "color") color = value;
    else if (key === "boxShadow") {
      for (const shadow of value === "none" ? [] : splitTop(value)) {
        const parts = splitTop(shadow, " ");
        const inset = parts.includes("inset");
        const lengths = parts.filter((p) => p !== "inset" && isLength(p));
        const paintParts = parts.filter((p) => p !== "inset" && !lengths.includes(p));
        if (lengths.length < 2 || lengths.length > 4) throw Error("Unsupported box-shadow: " + shadow);
        const effect = newEffect(inset ? "Inner shadow" : "Shadow");
        const [x, y, blur = "0px", spread = "0px"] = lengths.map(field);
        Object.assign(effect.fields, { x, y, blur, spread, color: paintParts.length ? paint(paintParts.join(" ")).color : "currentColor" });
        shadows.push(effect);
      }
    } else if (key === "filter" || key === "backdropFilter") {
      for (const part of value === "none" ? [] : splitTop(value, " ")) {
        const fn = /^([a-z-]+)\(([\s\S]*)\)$/i.exec(part);
        if (!fn || !(fn[1] in filterDefaults)) throw Error("Unsupported filter: " + part);
        const effect = newEffect(key === "filter" ? "Filter" : "Backdrop filter");
        Object.assign(effect.fields, { type: fn[1], amount: field(fn[2].trim()) });
        (key === "filter" ? filters : backdrops).push(effect);
      }
    } else if (key === "border" || key in sideNames) {
      if (value !== "none") borders.push(line(value, "Border", { sides: key === "border" ? "All" : sideNames[key] }));
    } else if (key === "outline") outline = value === "none" ? null : value;
    else if (key === "outlineOffset") outlineOffset = value;
    else if (key === "WebkitTextStroke") stroke = value;
    else rest.push({ key, css, value });
  }

  const textFill = layer.kind === "Text";
  if (background !== null && (!textFill || color === "transparent")) {
    for (const source of background === "none" ? [] : splitTop(background)) fills.push(backgroundLayer(source));
  }
  if (textFill && color !== null && (background === null || color !== "transparent")) fills.push(backgroundLayer(color));
  if (textFill && background !== null && color !== "transparent") throw Error("Give text a color, or a background with color: transparent for a gradient.");
  const effects = [...fills, ...borders];
  if (outline) effects.push(line(outline, "Outline", { offset: field(outlineOffset ?? "0px") }));
  if (stroke) {
    const parts = splitTop(stroke, " ");
    const effect = newEffect("Text stroke");
    Object.assign(effect.fields, { width: field(parts[0]), color: paint(parts.slice(1).join(" ") || "currentColor").color });
    effects.push(effect);
  }
  effects.push(...shadows, ...filters, ...backdrops);
  return { effects, fills: fills.length > 0 || background !== null || (textFill && color !== null), color: textFill ? null : color, rest };
}
