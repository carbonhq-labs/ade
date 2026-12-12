import { embeddedImage, localCssValue, newLayer, pixels, styleKeys } from "./model.js";
import { resizePath } from "./vectorPath.js";
import { importSvg } from "./svgImport.js";
import { isJsx, jsxToHtml } from "./jsxMarkup.js";
import { boardLayerStyle } from "./document";
import { codeStyle, readEffects, reconcileEffects, splitTop, tokenVariables } from "./layerCss.js";
import { inlineKeys, validRuns } from "./textRuns.js";

const typography = new Set(["fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "textAlign", "textTransform", "textDecoration"]);
const layout = new Set(["display", "gap", "padding", "flexDirection", "flexWrap", "alignItems", "justifyContent", "justifyItems", "gridTemplateColumns"]);

function tokenReader(tokens, variables) {
  const byVariable = new Map(tokens.map((token) => [variables.get(token.id).trimEnd(), token]));
  return (value) => {
    const variable = /^var\(\s*(--[\s\S]+?)\s*\)$/.exec(value);
    if (!variable) return null;
    const token = byVariable.get(variable[1]);
    if (!token) throw Error("Unknown canvas token " + variable[1] + ". Use the variable from export-jsx.");
    return token;
  };
}

const svgPaintStyles = new Set([
  "color", "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity",
  "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "opacity", "stop-color", "stop-opacity",
]);

const svgTags = new Set("svg g defs symbol use path line polygon polyline circle ellipse rect linearGradient radialGradient stop title desc".split(" "));
const svgAttrs = new Set(("id aria-label xmlns xmlns:xlink viewBox preserveAspectRatio overflow width height transform x y x1 x2 y1 y2 " +
  "cx cy r rx ry points d href xlink:href gradientUnits gradientTransform offset").split(" "));

function prepareSvg(root) {
  for (const node of [root, ...root.querySelectorAll("*")]) {
    if (!svgTags.has(node.localName)) throw Error("Unsupported SVG element: " + node.localName);
    for (const declaration of (node.getAttribute("style") ?? "").split(";")) {
      if (!declaration.trim()) continue;
      const colon = declaration.indexOf(":");
      const key = declaration.slice(0, colon).trim().toLowerCase();
      const value = declaration.slice(colon + 1).trim();
      const dimension = node === root && (key === "width" || key === "height");
      if (colon < 1 || (!svgPaintStyles.has(key) && !dimension) || !CSS.supports(key, value))
        throw Error("Unsupported SVG style: " + declaration);
      if (dimension && !/^(?:0|(?:\d*\.)?\d+(?:px|pt|pc|in|cm|mm))$/i.test(value))
        throw Error("Use an absolute SVG dimension: " + declaration);
      node.setAttribute(key, value);
    }
    node.removeAttribute("style");
    for (const { name, value } of node.attributes) {
      if (!svgAttrs.has(name) && !svgPaintStyles.has(name))
        throw Error("Unsupported SVG attribute: " + name);
      if (value.includes("var(") && !["color", "fill", "stroke", "stop-color"].includes(name))
        throw Error("Unsupported SVG token on " + name);
    }
  }
}

/** Inline declarations with camelCase keys. Semicolons inside parentheses, as in a data URL, stay in their value. */
function declarations(node) {
  const out = [];
  for (const declaration of splitTop(node.getAttribute("style") ?? "", ";")) {
    if (!declaration.trim()) continue;
    const colon = declaration.indexOf(":");
    if (colon < 1) throw Error("Unsupported inline declaration: " + declaration);
    const css = declaration.slice(0, colon).trim().toLowerCase();
    const key = css.replace(/^-webkit-/, "webkit-").replace(/-([a-z])/g, (_, c) => c.toUpperCase()).replace(/^webkit/, "Webkit");
    out.push({ key, css, value: declaration.slice(colon + 1).trim() });
  }
  return out;
}

function paintReader(tokenFor, supports) {
  return { supports, tokenKind: (value) => tokenFor(value)?.kind ?? null, field: (value) => {
    const token = tokenFor(value);
    if (token) return "@" + token.id;
    if (!localCssValue(value)) throw Error("Unsupported value: " + value);
    return value;
  } };
}

function applyStyles(node, layer, textStyle, tokenFor) {
  const reader = paintReader(tokenFor, (property, value) => CSS.supports(property, value));
  const { effects, fills, color, rest } = readEffects(layer, declarations(node), reader);
  if (fills && layer.kind === "Rectangle" && node.localName === "img") throw Error("An img takes its image from src. Use a div for other fills.");
  layer.effects = [...(fills ? [] : layer.effects.filter((e) => e.kind === "Fill")), ...effects];
  if (color !== null) textStyle.color = reader.field(color);
  // Every layer stores the layout keys, so exported code writes them on text and shapes too.
  const defaults = newLayer(layer.kind, "", null, 0, 0).style;
  for (const { key, css, value: literal } of rest) {
    const token = tokenFor(literal);
    const cssValue = token?.value ?? literal;
    const value = token ? "@" + token.id : literal;
    if (!localCssValue(cssValue) || !CSS.supports(css, cssValue))
      throw Error("Unsupported inline declaration: " + css + ": " + literal);
    if (typography.has(key) && node.localName === "img") throw Error("Text style on img: " + css);
    if (typography.has(key)) textStyle[key] = value;
    else {
      if (!styleKeys.has(key) || (layout.has(key) && layer.kind !== "Frame" && defaults[key] !== value))
        throw Error("Unsupported property on <" + node.localName + ">: " + css);
      if (key === "display" && !["flex", "grid", "inline-grid", "inline-flex", "block"].includes(value))
        throw Error("Use flex, grid or block for frame display.");
      layer.style[key] = value;
    }
  }
  return fills;
}

// What a kept vector takes from its svg: the box. Its path and paint stay as they were.
const vectorBox = new Set(["width", "height", "rotate", "opacity", "mixBlendMode", "display", "overflow"]);

function placeVector(node, layer) {
  for (const { key, css, value } of declarations(node)) {
    if (key === "left" || key === "top") {
      const n = /^(-?(?:\d*\.)?\d+)(?:px)?$/.exec(value);
      if (n) layer[key === "left" ? "x" : "y"] = Number(n[1]);
    } else if (vectorBox.has(key) && localCssValue(value) && CSS.supports(css, value)) layer.style[key] = value;
  }
  // A saved path matches its layer's size, so a new width or height scales the path too.
  const [width, height] = [pixels(layer.style.width), pixels(layer.style.height)];
  if (layer.path && (width !== layer.path.width || height !== layer.path.height)) {
    if (!(width > 0 && height > 0)) throw Error("Size an svg with width and height in pixels.");
    layer.path = resizePath(layer.path, width, height);
  }
}

/** Reads one text element's children into its text and styled runs. */
function textContent(node, preserve) {
  let text = "";
  const runs = [];
  const collapse = (s) => (preserve ? s : s.replace(/[\t\n\r ]+/g, " "));
  for (const child of node.childNodes) {
    if (child.nodeType === 3) text += collapse(child.data);
    else if (child.localName === "br") text += "\n";
    else if (child.localName === "span") {
      if ([...child.children].some((c) => c.localName !== "br")) throw Error("A styled span inside text holds text alone.");
      for (const attr of child.attributes) if (attr.name !== "style") throw Error("Unsupported attribute on a text span: " + attr.name);
      const style = {};
      for (const { key, value } of declarations(child)) {
        if (key === "backgroundClip" || key === "WebkitBackgroundClip" || (key === "color" && value === "transparent")) continue;
        if (!inlineKeys.includes(key)) throw Error("Unsupported style on a text span: " + key);
        style[key] = value;
      }
      const start = text.length;
      for (const inner of child.childNodes) text += inner.nodeType === 3 ? collapse(inner.data) : "\n";
      if (Object.keys(style).length && text.length > start) runs.push({ start, end: text.length, style });
    } else if (child.nodeType === 1) throw Error("Text holds plain text, <br> and styled spans only.");
  }
  if (!validRuns(text, runs)) throw Error("Unsupported inline style in text.");
  return { text, runs };
}

const compatible = { div: ["Frame", "Rectangle", "React"], span: ["Text"], p: ["Text"], img: ["Rectangle"], svg: ["Vector"], video: ["Video"] };

/**
 * Writes one group of HTML or JSX as canvas layers. With `replace`, the group takes that layer's
 * place: same parent, same slot among its siblings. An element whose id names a layer in the
 * replaced subtree keeps that id, its name, and what CSS cannot carry (a vector's path, a video,
 * React code), so `export-jsx` output edited and written back changes only what was edited.
 * A root with no id of its own takes the replaced layer's id alone.
 */
export function importHtml(doc, { page, parent = null, markup, replace = null }) {
  if (typeof markup !== "string" || markup.length > 5 << 20) throw Error("Provide HTML or JSX of at most 5 MB.");
  const jsx = isJsx(markup);
  const html = jsx ? jsxToHtml(markup) : markup;
  const variables = tokenVariables(doc.tokens);
  const tokenFor = tokenReader(doc.tokens, variables);
  const exportTokens = doc.tokens.map((t) => ({ ...t, value: "var(" + variables.get(t.id) + ")" }));
  const previous = new Map();
  let target = null;
  if (replace != null) {
    target = doc.elements.find((l) => l.id === replace);
    if (!target) throw Error("Unknown layer: " + replace);
    if (page && page !== target.page) throw Error("That layer is on another page.");
    page = target.page;
    parent = target.parent;
    const ids = new Set([target.id]);
    // A child can come before its parent in document order, so walk until nothing is added.
    for (let size = 0; size !== ids.size; ) {
      size = ids.size;
      for (const layer of doc.elements) if (ids.has(layer.parent)) ids.add(layer.id);
    }
    for (const layer of doc.elements) if (ids.has(layer.id)) previous.set(layer.id, layer);
  }
  const existing = new Set(doc.elements.map((l) => l.id));
  const used = new Set();
  // Template contents stay inert, including image requests, until converted to native layers.
  const template = document.createElement("template");
  template.innerHTML = html;
  const layers = [];
  const claim = (node, tag) => {
    const id = node.getAttribute("id");
    const old = id && previous.get(id);
    if (!old || used.has(id) || !compatible[tag]?.includes(old.kind)) return null;
    used.add(id);
    return old;
  };
  // An id copied from `export-jsx` names nothing; a hand-written one still names its layer.
  const nameOf = (node, old, fallback) =>
    node.getAttribute("data-name") || node.getAttribute("aria-label") ||
    (node.id && !existing.has(node.id) ? node.id : "") || node.getAttribute("alt") || old?.name || fallback;
  function walk(node, owner, inherited, depth) {
    if (node.nodeType === 8 || (node.nodeType === 3 && !node.data.trim())) return;
    if (layers.length >= 2000 || depth > 48) throw Error("HTML exceeds the layer or nesting limit.");
    const tag = node.localName;
    const old = tag ? claim(node, tag) : null;
    if (tag === "svg" && old) {
      const layer = { ...JSON.parse(JSON.stringify(old)), parent: owner, page };
      layer.name = nameOf(node, old, layer.name);
      placeVector(node, layer);
      layers.push(layer);
      return;
    }
    if (tag === "svg") {
      const name = node.getAttribute("data-name");
      node.removeAttribute("data-name");
      if (existing.has(node.id)) node.removeAttribute("id");
      const box = { x: 0, y: 0 };
      let rotate = null;
      const kept = declarations(node).filter(({ key, value }) => {
        if (key === "left" || key === "top") box[key === "left" ? "x" : "y"] = parseFloat(value) || 0;
        if (key === "rotate") rotate = value;
        return !["position", "left", "top", "rotate", "display", "flexShrink", "boxSizing", "pointerEvents", "overflow", "mixBlendMode"].includes(key);
      });
      node.setAttribute("style", kept.map((d) => d.css + ":" + d.value).join(";"));
      prepareSvg(node);
      const svg = importSvg(node.outerHTML, { page, parent: owner, ...box }, (paint, opacity) => {
        const token = paint?.startsWith("@")
          ? doc.tokens.find(t => "@" + t.id === paint)
          : tokenFor(paint);
        if (!token) return;
        if (token.kind !== "Color" || (opacity != null && Number(opacity) !== 1))
          throw Error("SVG token paint requires a Color token at full paint opacity.");
        return "@" + token.id;
      }, { color: inherited.color ?? "black" });
      if (svg.dropped.length) throw Error("Unsupported SVG content: " + svg.dropped.join(", "));
      if (name) svg.layers[0].name = name;
      if (rotate && localCssValue(rotate) && CSS.supports("rotate", rotate)) svg.layers[0].style.rotate = rotate;
      layers.push(...svg.layers);
      return;
    }
    if (tag === "canvas-component")
      throw Error("A component stands for a React layer. Keep that layer's id on the div around it, or add one with layer add React.");
    if (tag === "video" && !old) throw Error("Add a video with layer media. A <video> keeps an existing video layer by its id.");
    const kind = old?.kind ?? (node.nodeType === 3 || ["span", "p"].includes(tag) ? "Text"
      : tag === "div" ? "Frame" : tag === "img" ? "Rectangle" : null);
    if (!kind) throw Error("Unsupported HTML element: <" + tag + ">");
    const layer = newLayer(kind, page, owner, old?.x ?? 0, old?.y ?? 0);
    if (old) {
      layer.id = old.id;
      for (const key of ["group", "shape", "video", "poster", "code", "css"]) if (old[key] !== undefined) layer[key] = old[key];
    }
    layers.push(layer);
    const defaultFill = layer.effects.find((e) => e.kind === "Fill");
    const textStyle = { ...inherited };
    if (kind !== "Rectangle" && kind !== "Video") Object.assign(layer.style, { width: "fit-content", height: "fit-content" });
    if (kind === "Frame") {
      Object.assign(layer.style, { display: "flex", flexDirection: "column", alignItems: "stretch" });
      defaultFill.fields.color = "transparent";
    }
    if (tag) {
      const allowed = ["style", "id", "aria-label", "data-name", ...(tag === "img" ? ["alt", "src"] : tag === "video" ? ["src", "poster"] : [])];
      for (const attr of node.attributes)
        if (!allowed.includes(attr.name)) throw Error("Unsupported attribute on <" + tag + ">: " + attr.name);
      layer.name = nameOf(node, old, layer.name);
      if (["flex", "inline-flex"].includes(node.style.display)) layer.style.flexDirection = "row";
      const filled = applyStyles(node, layer, textStyle, tokenFor);
      // Exported code names every fill, so a kept layer written with none has none.
      if (old && !filled && tag !== "img") layer.effects = layer.effects.filter((e) => e !== defaultFill);
    }
    const { color, ...font } = textStyle;
    Object.assign(layer.style, font);
    if (kind === "Text") {
      if (node.nodeType === 3) layer.text = jsx ? node.data : node.data.replace(/[\t\n\r ]+/g, " ");
      else {
        const { text, runs } = textContent(node, jsx);
        layer.text = text;
        if (runs.length) layer.runs = runs;
      }
      // Text with no color of its own takes the one its frame set.
      if (color && layer.effects.includes(defaultFill)) defaultFill.fields.color = color;
    } else if (tag === "img") {
      const image = node.getAttribute("src") || "";
      if (!embeddedImage.test(image)) throw Error("img requires an embedded PNG, JPEG, GIF or WebP data URL.");
      Object.assign(defaultFill.fields, { type: "Image", image });
    } else if (kind === "Frame") {
      const childStyle = { color };
      for (const key of Object.keys(font)) childStyle[key] = "inherit";
      for (const child of node.childNodes) walk(child, layer.id, childStyle, depth + 1);
    } else if ([...node.children].some((c) => c.localName !== "canvas-component"))
      throw Error("A " + kind + " layer has no children.");
    if (old) {
      const style = codeStyle(old, exportTokens, boardLayerStyle(old, exportTokens, true));
      const exported = Object.entries(style).map(([key, value]) => ({ key, value: String(value) }));
      const before = readEffects({ kind }, exported, paintReader(tokenFor)).effects;
      layer.effects = reconcileEffects(old.effects, before, layer.effects);
    }
  }
  const roots = [...template.content.childNodes].filter(node =>
    node.nodeType !== 8 && (node.nodeType !== 3 || node.data.trim()));
  if (roots.length !== 1) throw Error("Provide one HTML group per call. Wrap sibling elements in a div.");
  const placed = roots[0].nodeType === 1 ? declarations(roots[0]).map((d) => d.key) : [];
  const unnamed = !(roots[0].nodeType === 1 && roots[0].hasAttribute("id"));
  walk(roots[0], parent, {}, 0);
  if (!layers.length || layers.length > 2000) throw Error("Provide between 1 and 2,000 canvas layers.");
  // A root with no id of its own takes the replaced layer's, and nothing else of it, so the
  // reader's selection and an agent's next command still find it.
  if (target && unnamed && !used.has(target.id)) {
    const fresh = layers[0].id;
    layers[0].id = target.id;
    for (const layer of layers) if (layer.parent === fresh) layer.parent = target.id;
  }
  if (target) {
    // Without left and top the group stays where the layer it replaces was.
    if (!placed.includes("left")) layers[0].x = target.x;
    if (!placed.includes("top")) layers[0].y = target.y;
    const next = [];
    for (const layer of doc.elements) {
      if (layer === target) next.push(...layers);
      else if (!previous.has(layer.id)) next.push(layer);
    }
    doc.elements = next;
  } else doc.elements.push(...layers);
  return layers.map(l => l.id);
}
