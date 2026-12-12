import { boardLayerStyle, usesFlow, vectorShadowFilter } from "./document";
import { exportSvg } from "./svgExport";
import { codeStyle, tokenVariables } from "./layerCss.js";
import { segments, spanStyle } from "./textRuns.js";

export function fillImage(layer, effectId) {
  const fill = layer.effects.find(effect => effect.kind === "Fill" && effect.fields.type === "Image" &&
    (effectId ? effect.id === effectId : effect.enabled));
  const match = /^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(fill?.fields.image ?? "");
  if (!match) throw Error("Choose an image fill on this layer.");
  return { mime: match[1], base64: match[2] };
}

const prop = (value) => "{" + JSON.stringify(value) + "}";
const kebab = key => key.replace(/[A-Z]/g, c => "-" + c.toLowerCase());

function attributes(style, tailwind) {
  const classes = [];
  if (tailwind) {
    for (const [key, raw] of Object.entries(style)) {
      if (raw == null || raw === "" || /[\s"'[\]\\_]/.test(raw) || String(raw).includes("url(")) continue;
      const unit = typeof raw === "number" && ["left", "top"].includes(key) ? "px" : "";
      classes.push("[" + kebab(key) + ":" + raw + unit + "]");
      delete style[key];
    }
  }
  const className = classes.length ? " className=" + prop(classes.join(" ")) : "";
  return className + " style=" + prop(style);
}

function vector(layer, tokens, index, attrs, style) {
  const { width, height } = layer.path;
  const neutral = { ...layer, effects: layer.effects.filter(e => e.kind !== "Shadow"), style: { ...layer.style, rotate: "0deg", opacity: "1" } };
  const markup = exportSvg({ elements: [neutral], tokens }, layer.id, new Map([[layer.id, { width, height, x: 0, y: 0 }]]));
  const svg = new DOMParser().parseFromString(markup, "image/svg+xml").documentElement;
  svg.removeAttribute("width");
  svg.removeAttribute("height");
  svg.setAttribute("viewBox", "0 0 " + width + " " + height);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("overflow", "visible");
  function serialize(node) {
    const attrs = Array.from(node.attributes, ({ name, value }) => {
      if (name === "id") value = "paint" + index + "-" + value;
      value = value.replace(/url\(#(\w+)\)/g, "url(#paint" + index + "-$1)");
      const key = name.replace(/-(\w)/g, (_, c) => c.toUpperCase());
      return " " + key + "=" + prop(value);
    }).join("");
    return "<" + node.tagName + (node === svg ? root : "") + attrs + ">" + Array.from(node.children, serialize).join("") + "</" + node.tagName + ">";
  }
  // The svg is the layer itself, so its id and box survive a round trip through `layer html`.
  const filter = [vectorShadowFilter(layer, tokens), style.filter].filter(Boolean).join(" ");
  const root = attrs({ ...style, filter: filter || undefined });
  return serialize(svg);
}

export function exportCode(doc, root, options) {
  const variables = tokenVariables(doc.tokens);
  const tokens = doc.tokens.map(t => ({ ...t, value: "var(" + variables.get(t.id) + ")" }));
  const children = new Map();
  for (const layer of doc.elements) {
    if (!children.has(layer.parent)) children.set(layer.parent, []);
    children.get(layer.parent).push(layer);
  }
  const files = {};
  let serial = 0;
  function draw(layer, inFlow, depth) {
    const index = serial++;
    let style = boardLayerStyle(layer, tokens, inFlow);
    if ("--ce-layer-radius" in style) {
      const radius = style["--ce-layer-radius"];
      delete style["--ce-layer-radius"];
      // Apply corner overrides after the base radius.
      style = { borderRadius: radius, ...style };
    }
    if (layer === root) Object.assign(style, { position: "relative", left: undefined, top: undefined });
    style = codeStyle(layer, tokens, style);
    const named = options.no_ids ? "" : " id=" + prop(layer.id) + (layer.name && layer.name !== layer.kind ? " data-name=" + prop(layer.name) : "");
    const attrsFor = (s) => named + attributes(s, options.tailwind);
    const attrs = attrsFor(style);
    const indent = "  ".repeat(depth);
    let body;
    if (layer.kind === "Text") {
      const parts = segments(layer).map(part => part.style
        ? "<span style=" + prop(spanStyle(part.style)) + ">" + prop(part.text) + "</span>"
        : prop(part.text));
      return indent + "<span" + attrs + ">" + parts.join("") + "</span>";
    }
    if (layer.kind === "Video") {
      const poster = layer.poster ? " poster=" + prop(layer.poster) : "";
      return indent + "<video" + attrs + " src=" + prop(layer.video) + poster + " />";
    }
    if (layer.kind === "Vector") return indent + vector(layer, tokens, index, attrsFor, style);
    if (layer.kind === "React") {
      const name = "CanvasLayer" + index;
      files[name + ".tsx"] = layer.code;
      if (layer.css) files[name + ".css"] = layer.css;
      body = "<" + name + " />";
    } else {
      const nested = children.get(layer.id) ?? [];
      body = nested.length ? "\n" + nested.map(l => draw(l, usesFlow(layer), depth + 1)).join("\n") + "\n" + indent : "";
    }
    return indent + "<div" + attrs + ">" + body + "</div>";
  }
  const tree = draw(root, false, 1);
  const imports = Object.keys(files).map(f => {
    if (f.endsWith(".css")) return 'import "./' + f + '";\n';
    const name = f.slice(0, -4);
    return 'import ' + name + ' from "./' + name + '";\n';
  }).join("");
  return { jsx: imports + "export default function CanvasDesign() {\n  return (\n" + tree + "\n  );\n}\n", files };
}
