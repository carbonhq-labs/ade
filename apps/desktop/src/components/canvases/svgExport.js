import { segments, gradientStops } from "./textRuns.js";
import { exportBoxes } from "./svgLayout.js";
import { resolve } from "./model.js";
import { pathFill } from "./vectorNetwork.js";

const escape = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;",
      })[c],
  );
const attrs = (fields) =>
  Object.entries(fields)
    .filter(([, v]) => v !== undefined && v !== "")
    .map(([k, v]) => " " + k + '="' + escape(v) + '"')
    .join("");
const element = (tag, fields, body) =>
  "<" + tag + attrs(fields) + (body === undefined ? "/>" : ">" + body + "</" + tag + ">");
function textLines(layer, defs) {
  const lines = [""];
  for (const {text, style} of segments(layer)) {
    const attrs = Object.fromEntries(Object.entries(style ?? {}).map(([key, value]) => [
      key === "color" ? "fill" : key.replace(/[A-Z]/g, c => "-" + c.toLowerCase()), value,
    ]));
    const stroke = /^(\S+)\s+(.+)$/.exec(style?.WebkitTextStroke ?? "");
    if (stroke) {
      attrs["stroke-width"] = stroke[1];
      attrs.stroke = stroke[2];
    }
    if (style?.backgroundImage) {
      const id = "gradient" + defs.length;
      const [start, end] = gradientStops(style.backgroundImage);
      defs.push(element("linearGradient", {id}, element("stop", {offset: "0%", "stop-color": start}) +
        element("stop", {offset: "100%", "stop-color": end})));
      attrs.fill = "url(#" + id + ")";
      delete attrs["background-image"];
    }
    text.split("\n").forEach((line, i) => {
      if (i) lines.push("");
      lines[lines.length-1] += style && line ? element("tspan", attrs, escape(line)) : escape(line);
    });
  }
  return lines.map((line, i) => element("tspan", {x: 0, dy: i ? "1.2em" : "1em"}, line)).join("");
}
function degrees(s) {
  const n = parseFloat(s) || 0;
  return n * (s?.endsWith("turn") ? 360 : s?.endsWith("grad") ? 0.9 : s?.endsWith("rad") ? 180 / Math.PI : 1);
}
export function vectorStrokeOutset(layer, tokens) {
  const stroke = layer.path && layer.effects.find(effect => effect.enabled && effect.kind === "Stroke");
  return stroke ? (parseFloat(resolve(stroke.fields.width, tokens)) || 0) / 2 : 0;
}

export function exportSvg(doc, layerId, measured) {
  const root = doc.elements.find((l) => l.id === layerId);
  if (!root) throw Error("Unknown layer.");
  const defs = [],
    children = new Map();
  for (const l of doc.elements) {
    if (!children.has(l.parent)) children.set(l.parent, []);
    children.get(l.parent).push(l);
  }
  const resolved = (fields) =>
    Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, resolve(v, doc.tokens)]));
  const rootStyle = resolved(root.style);
  const boxes = measured ?? exportBoxes(doc, root, children, value => resolve(value, doc.tokens));
  function draw(layer) {
    const box = boxes.get(layer.id);
    const style = resolved(layer.style);
    const { width: w, height: h } = box;
    const effect = (k) => layer.effects.find((e) => e.enabled && e.kind === k);
    const fill = effect("Fill"),
      f = resolved(fill?.fields ?? {}),
      s = resolved(effect("Stroke")?.fields ?? {});
    let paint = f.color ?? "none";
    if (["Linear", "Radial"].includes(f.type)) {
      const id = "gradient" + defs.length;
      const stops = [
        [f.startAt || "0%", f.color],
        ...(fill.stops ?? []).map((stop) => [stop.at, resolve(stop.color, doc.tokens)]),
        [f.endAt || "100%", f.end],
      ];
      const angle = (degrees(f.angle) * Math.PI) / 180,
        dx = Math.sin(angle),
        dy = -Math.cos(angle),
        len = Math.abs(dx) * w + Math.abs(dy) * h;
      defs.push(
        element(
          f.type === "Linear" ? "linearGradient" : "radialGradient",
          {
            id,
            ...(f.type === "Linear" && {
              gradientUnits: "userSpaceOnUse",
              x1: (w - len * dx) / 2,
              y1: (h - len * dy) / 2,
              x2: (w + len * dx) / 2,
              y2: (h + len * dy) / 2,
            }),
          },
          stops.map(([offset, color]) => element("stop", { offset, "stop-color": color })).join(""),
        ),
      );
      paint = "url(#" + id + ")";
    }
    if (f.type === "Image" && f.image) {
      const id = "image" + defs.length;
      const fit = f.fit === "cover" ? "xMidYMid slice" : f.fit === "100% 100%" ? "none" : "xMidYMid meet";
      defs.push(element("pattern", { id, width: w, height: h, patternUnits: "userSpaceOnUse" },
        element("image", { width: w, height: h, href: f.image, preserveAspectRatio: fit })));
      paint = "url(#" + id + ")";
    }
    const angle = degrees(style.rotate);
    const common = {
      transform:
        (layer === root ? "" : `translate(${box.x} ${box.y})`) +
        (angle ? ` rotate(${angle} ${w / 2} ${h / 2})` : ""),
      opacity: style.opacity,
    };
    const shadow = effect("Shadow");
    if (shadow) {
      const id = "shadow" + defs.length,
        sh = resolved(shadow.fields);
      defs.push(
        element(
          "filter",
          { id },
          element("feDropShadow", {
            dx: parseFloat(sh.x),
            dy: parseFloat(sh.y),
            stdDeviation: parseFloat(sh.blur) / 2,
            "flood-color": sh.color,
          }),
        ),
      );
      common.filter = "url(#" + id + ")";
    }
    const fillAttrs = { fill: paint, "fill-opacity": f.opacity };
    if (layer.path) {
      const strokeAttrs = {
        stroke: s.color,
        "stroke-width": s.width,
        "stroke-linecap": s.cap,
        "stroke-linejoin": s.join,
        "stroke-dasharray": s.dash,
      };
      const filled = pathFill(layer.path);
      if (filled.d === layer.path.d)
        return element("path", { ...common, ...fillAttrs, d: filled.d, "fill-rule": filled.rule, ...strokeAttrs });
      // A network fills its regions, which need not follow the stroked path.
      return element(
        "g",
        common,
        (filled.d ? element("path", { ...fillAttrs, d: filled.d, "fill-rule": filled.rule }) : "") +
          element("path", { d: layer.path.d, fill: "none", ...strokeAttrs }),
      );
    }
    const rect = {
      width: w,
      height: h,
      rx: parseFloat(style.borderRadius) || 0,
    };
    if (layer.kind === "Video") {
      if (!layer.poster) throw Error("This video has no still preview to export.");
      return element("image", { ...common, width: w, height: h, href: layer.poster });
    }
    // A component only exists while its frame runs, so export keeps its box and paint.
    if (layer.kind === "React") return element("rect", { ...common, ...fillAttrs, ...rect });
    if (layer.kind === "Rectangle") return element("rect", { ...common, ...fillAttrs, ...rect });
    if (layer.kind === "Text")
      return element(
        "text",
        {
          ...common,
          ...fillAttrs,
          "xml:space": "preserve",
          "font-family": style.fontFamily,
          "font-size": style.fontSize,
          "font-weight": style.fontWeight,
        },
        textLines(layer, defs),
      );
    let contents = (children.get(layer.id) ?? []).map(draw).join("");
    if (style.overflow === "hidden") {
      const id = "clip" + defs.length;
      defs.push(element("clipPath", { id }, element("rect", rect)));
      contents = element("g", { "clip-path": "url(#" + id + ")" }, contents);
    }
    return element("g", common, (fill ? element("rect", { ...fillAttrs, ...rect }) : "") + contents);
  }
  const body = draw(root);
  const { width: w, height: h } = boxes.get(root.id);
  const angle = (degrees(rootStyle.rotate) * Math.PI) / 180;
  const bleed = 2 * vectorStrokeOutset(root, doc.tokens);
  const width = Math.abs(Math.cos(angle)) * w + Math.abs(Math.sin(angle)) * h + bleed;
  const height = Math.abs(Math.sin(angle)) * w + Math.abs(Math.cos(angle)) * h + bleed;
  return element(
    "svg",
    {
      xmlns: "http://www.w3.org/2000/svg",
      width,
      height,
      viewBox: `${(w - width) / 2} ${(h - height) / 2} ${width} ${height}`,
    },
    (defs.length ? element("defs", {}, defs.join("")) : "") + body,
  );
}
