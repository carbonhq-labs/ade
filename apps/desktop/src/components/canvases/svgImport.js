import { inlineKeys } from "./textRuns.js";
import { localCssValue, newLayer, newEffect, uid } from "./model.js";
import { normalizePath, transformPath, rebasePath } from "./vectorPath.js";

const identity = [1, 0, 0, 1, 0, 0];
const translate = (x, y) => [1, 0, 0, 1, x, y];
function compose([a, b, c, d, e, f], [g, h, i, j, k, l]) {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}
const numbers = (s) => (s?.match(/[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:e[+-]?\d+)?/gi) ?? []).map(Number);
function transform(s = "") {
  let matrix = identity;
  for (const [, op, args] of s.matchAll(/(\w+)\s*\(([^()]*)\)/g)) {
    const n = numbers(args),
      [x, y, z] = n,
      a = (x * Math.PI) / 180;
    let m;
    switch (op) {
      case "matrix":
        m = n;
        break;
      case "translate":
        m = translate(x, y ?? 0);
        break;
      case "scale":
        m = [x, 0, 0, y ?? x, 0, 0];
        break;
      case "rotate":
        m = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
        if (y !== undefined) m = compose(compose(translate(y, z), m), translate(-y, -z));
        break;
      case "skewX":
        m = [1, 0, Math.tan(a), 1, 0, 0];
        break;
      case "skewY":
        m = [1, Math.tan(a), 0, 1, 0, 0];
        break;
      default:
        throw Error("Unknown SVG transform: " + op);
    }
    matrix = compose(matrix, m);
  }
  return matrix;
}
const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
function decode(s) {
  return s.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, (ref, key) => {
    if (key[0] !== "#") return entities[key] ?? ref;
    const code = Number(key.slice(1).replace(/^x/i, "0x"));
    return code <= 0x10ffff ? String.fromCodePoint(code) : "�";
  });
}
function xml(source) {
  let bytes = 0;
  for (const char of source) {
    const n = char.codePointAt(0);
    bytes += n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4;
    if (bytes > 5 * 1024 * 1024) throw Error("SVG exceeds 5 MB.");
  }
  const document = { children: [] },
    stack = [document],
    ids = new Map(),
    styles = [];
  const token =
    /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE\s+(?:[^\[>"']|"[^"]*"|'[^']*')*(?:\[[\s\S]*?\]\s*)?>|<\/(\w[\w:.-]*)\s*>|<([\w:.-]+)((?:[^<>"']|"[^"]*"|'[^']*')*)>|([^<]+)/iy;
  let i = 0;
  while (i < source.length) {
    token.lastIndex = i;
    const match = token.exec(source);
    if (!match) throw Error("Malformed SVG at character " + i);
    i = token.lastIndex;
    const [, cdata, close, open, attrs, text] = match,
      top = stack.at(-1);
    if (close) {
      if (top.tag !== close) throw Error("Mismatched SVG closing tag: " + close);
      stack.pop();
    } else if (open) {
      if (stack.length > 64) throw Error("SVG nesting exceeds 64.");
      const a = Object.create(null);
      for (const [, key, , value] of attrs.matchAll(/([^\s=/'"]+)\s*=\s*(["'])([\s\S]*?)\2/g))
        if (!/^on/i.test(key)) a[key] = decode(value);
      const node = {
        tag: open,
        a,
        children: [],
        text: "",
        ignored: top.ignored || open === "script",
      };
      if (!node.ignored) {
        top.children.push(node);
        if (top.parts) top.parts.push(node);
        if (open === "text" || (top.parts && ["tspan", "a"].includes(open))) node.parts = [];
        if (a.id) ids.set(a.id, node);
        if (open === "style") styles.push(node);
      }
      if (!attrs.trimEnd().endsWith("/")) stack.push(node);
    } else if (top.parts) top.parts.push(cdata ?? decode(text ?? ""));
    else if (top.tag === "style") top.text += cdata ?? decode(text ?? "");
  }
  if (stack.length !== 1 || document.children.length !== 1 || document.children[0].tag !== "svg")
    throw Error("Expected one complete SVG element.");
  return { root: document.children[0], ids, styles };
}
const units = {
  "": 1,
  px: 1,
  in: 96,
  pt: 96 / 72,
  pc: 16,
  mm: 96 / 25.4,
  cm: 96 / 2.54,
};
function length(s, fallback = 0) {
  const m = String(s)
    .trim()
    .match(/^([+-]?(?:\d*\.\d+|\d+\.?\d*)(?:e[+-]?\d+)?)(px|pt|pc|mm|cm|in)?$/i);
  return m ? Number(m[1]) * units[m[2] ?? ""] : fallback;
}
function viewport(a) {
  const [x, y, w, h] = numbers(a.viewBox);
  const width = length(a.width, w),
    height = length(a.height, h);
  if (!(w > 0 && h > 0)) return { width, height, m: identity };
  let sx = width / w,
    sy = height / h,
    dx = 0,
    dy = 0;
  const align = a.preserveAspectRatio ?? "xMidYMid meet";
  if (align !== "none") {
    sx = sy = align.includes("slice") ? Math.max(sx, sy) : Math.min(sx, sy);
    dx = (width - w * sx) * (align.includes("xMin") ? 0 : align.includes("xMax") ? 1 : 0.5);
    dy = (height - h * sy) * (align.includes("YMin") ? 0 : align.includes("YMax") ? 1 : 0.5);
  }
  return { width, height, m: [sx, 0, 0, sy, dx - x * sx, dy - y * sy] };
}
function shape(tag, a) {
  const n = (k) => length(a[k]);
  switch (tag) {
    case "path":
      return a.d;
    case "line":
      return `M${n("x1")} ${n("y1")} L${n("x2")} ${n("y2")}`;
    case "polygon":
    case "polyline":
      return a.points?.trim() && "M" + a.points + (tag === "polygon" ? " Z" : "");
    case "circle":
    case "ellipse": {
      const x = n("cx"),
        y = n("cy"),
        rx = n(tag === "circle" ? "r" : "rx"),
        ry = n(tag === "circle" ? "r" : "ry");
      if (rx > 0 && ry > 0)
        return `M${x - rx} ${y} a${rx} ${ry} 0 1 0 ${2 * rx} 0 a${rx} ${ry} 0 1 0 ${-2 * rx} 0 Z`;
      break;
    }
    case "rect": {
      const x = n("x"),
        y = n("y"),
        w = n("width"),
        h = n("height");
      if (w <= 0 || h <= 0) break;
      const rx = Math.min(w / 2, length(a.rx, n("ry"))),
        ry = Math.min(h / 2, length(a.ry, n("rx")));
      if (!(rx > 0 && ry > 0)) return `M${x} ${y} h${w} v${h} h${-w} Z`;
      const arc = `a${rx} ${ry} 0 0 1`;
      return `M${x + rx} ${y} h${w - 2 * rx} ${arc} ${rx} ${ry} v${h - 2 * ry} ${arc} ${-rx} ${ry} h${2 * rx - w} ${arc} ${-rx} ${-ry} v${2 * ry - h} ${arc} ${rx} ${-ry} Z`;
    }
  }
}
function declarations(text = "") {
  return Object.fromEntries(
    [...text.matchAll(/(?:^|;)\s*([\w-]+)\s*:\s*([^;]+)/g)].map(([, k, v]) => [k, v.trim()]),
  );
}
function stylesheet(styles) {
  const rules = [];
  for (const node of styles)
    for (const [, selectors, body] of node.text
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .matchAll(/([^{}]+)\{([^{}]*)\}/g))
      for (const selector of selectors.split(",").map((s) => s.trim())) {
        if (!/^[.#]?[\w-]+$/.test(selector)) continue;
        rules.push({
          selector,
          fields: declarations(body),
          weight: selector[0] === "#" ? 2 : selector[0] === "." ? 1 : 0,
        });
      }
  return rules.sort((a, b) => a.weight - b.weight);
}
function fraction(s = "1") {
  const n = parseFloat(s) / (String(s).endsWith("%") ? 100 : 1);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 1;
}
const pct = (s) => Number((fraction(s) * 100).toFixed(5)) + "%";
const hex = (n) =>
  Math.max(0, Math.min(255, Math.round(n)))
    .toString(16)
    .padStart(2, "0");
function color(value, opacity) {
  let s = (value ?? "black").trim().toLowerCase();
  s = Object.hasOwn(named, s) ? named[s] : s;
  if (s === "transparent") s = "#00000000";
  if (/^#[\da-f]{3,4}$/.test(s)) s = "#" + [...s.slice(1)].map((c) => c + c).join("");
  if (/^rgba?\(/.test(s)) {
    const [r, g, b, a] = s.match(/[+-]?[\d.]+%?/g) ?? [];
    if (b)
      s =
        "#" +
        [r, g, b].map((v) => hex(parseFloat(v) * (v.endsWith("%") ? 2.55 : 1))).join("") +
        (a ? hex(255 * fraction(a)) : "");
  }
  if (/^(?:hsl|hsla|hwb|lab|lch|oklab|oklch|color)\([a-z0-9.%+ /,-]+\)$/i.test(s) && fraction(opacity) === 1)
    return s;
  if (!/^#[\da-f]{6}([\da-f]{2})?$/.test(s)) s = "#000000";
  const alpha = hex(parseInt(s.slice(7) || "ff", 16) * fraction(opacity));
  return s.slice(0, 7) + (alpha === "ff" ? "" : alpha);
}
const named = {
  aliceblue: "#f0f8ff",
  antiquewhite: "#faebd7",
  aqua: "#00ffff",
  aquamarine: "#7fffd4",
  azure: "#f0ffff",
  beige: "#f5f5dc",
  bisque: "#ffe4c4",
  black: "#000000",
  blanchedalmond: "#ffebcd",
  blue: "#0000ff",
  blueviolet: "#8a2be2",
  brown: "#a52a2a",
  burlywood: "#deb887",
  cadetblue: "#5f9ea0",
  chartreuse: "#7fff00",
  chocolate: "#d2691e",
  coral: "#ff7f50",
  cornflowerblue: "#6495ed",
  cornsilk: "#fff8dc",
  crimson: "#dc143c",
  cyan: "#00ffff",
  darkblue: "#00008b",
  darkcyan: "#008b8b",
  darkgoldenrod: "#b8860b",
  darkgray: "#a9a9a9",
  darkgreen: "#006400",
  darkgrey: "#a9a9a9",
  darkkhaki: "#bdb76b",
  darkmagenta: "#8b008b",
  darkolivegreen: "#556b2f",
  darkorange: "#ff8c00",
  darkorchid: "#9932cc",
  darkred: "#8b0000",
  darksalmon: "#e9967a",
  darkseagreen: "#8fbc8f",
  darkslateblue: "#483d8b",
  darkslategray: "#2f4f4f",
  darkslategrey: "#2f4f4f",
  darkturquoise: "#00ced1",
  darkviolet: "#9400d3",
  deeppink: "#ff1493",
  deepskyblue: "#00bfff",
  dimgray: "#696969",
  dimgrey: "#696969",
  dodgerblue: "#1e90ff",
  firebrick: "#b22222",
  floralwhite: "#fffaf0",
  forestgreen: "#228b22",
  fuchsia: "#ff00ff",
  gainsboro: "#dcdcdc",
  ghostwhite: "#f8f8ff",
  gold: "#ffd700",
  goldenrod: "#daa520",
  gray: "#808080",
  green: "#008000",
  greenyellow: "#adff2f",
  grey: "#808080",
  honeydew: "#f0fff0",
  hotpink: "#ff69b4",
  indianred: "#cd5c5c",
  indigo: "#4b0082",
  ivory: "#fffff0",
  khaki: "#f0e68c",
  lavender: "#e6e6fa",
  lavenderblush: "#fff0f5",
  lawngreen: "#7cfc00",
  lemonchiffon: "#fffacd",
  lightblue: "#add8e6",
  lightcoral: "#f08080",
  lightcyan: "#e0ffff",
  lightgoldenrodyellow: "#fafad2",
  lightgray: "#d3d3d3",
  lightgreen: "#90ee90",
  lightgrey: "#d3d3d3",
  lightpink: "#ffb6c1",
  lightsalmon: "#ffa07a",
  lightseagreen: "#20b2aa",
  lightskyblue: "#87cefa",
  lightslategray: "#778899",
  lightslategrey: "#778899",
  lightsteelblue: "#b0c4de",
  lightyellow: "#ffffe0",
  lime: "#00ff00",
  limegreen: "#32cd32",
  linen: "#faf0e6",
  magenta: "#ff00ff",
  maroon: "#800000",
  mediumaquamarine: "#66cdaa",
  mediumblue: "#0000cd",
  mediumorchid: "#ba55d3",
  mediumpurple: "#9370db",
  mediumseagreen: "#3cb371",
  mediumslateblue: "#7b68ee",
  mediumspringgreen: "#00fa9a",
  mediumturquoise: "#48d1cc",
  mediumvioletred: "#c71585",
  midnightblue: "#191970",
  mintcream: "#f5fffa",
  mistyrose: "#ffe4e1",
  moccasin: "#ffe4b5",
  navajowhite: "#ffdead",
  navy: "#000080",
  oldlace: "#fdf5e6",
  olive: "#808000",
  olivedrab: "#6b8e23",
  orange: "#ffa500",
  orangered: "#ff4500",
  orchid: "#da70d6",
  palegoldenrod: "#eee8aa",
  palegreen: "#98fb98",
  paleturquoise: "#afeeee",
  palevioletred: "#db7093",
  papayawhip: "#ffefd5",
  peachpuff: "#ffdab9",
  peru: "#cd853f",
  pink: "#ffc0cb",
  plum: "#dda0dd",
  powderblue: "#b0e0e6",
  purple: "#800080",
  rebeccapurple: "#663399",
  red: "#ff0000",
  rosybrown: "#bc8f8f",
  royalblue: "#4169e1",
  saddlebrown: "#8b4513",
  salmon: "#fa8072",
  sandybrown: "#f4a460",
  seagreen: "#2e8b57",
  seashell: "#fff5ee",
  sienna: "#a0522d",
  silver: "#c0c0c0",
  skyblue: "#87ceeb",
  slateblue: "#6a5acd",
  slategray: "#708090",
  slategrey: "#708090",
  snow: "#fffafa",
  springgreen: "#00ff7f",
  steelblue: "#4682b4",
  tan: "#d2b48c",
  teal: "#008080",
  thistle: "#d8bfd8",
  tomato: "#ff6347",
  turquoise: "#40e0d0",
  violet: "#ee82ee",
  wheat: "#f5deb3",
  white: "#ffffff",
  whitesmoke: "#f5f5f5",
  yellow: "#ffff00",
  yellowgreen: "#9acd32",
};
export function importSvg(markup, { page, parent = null, x = 0, y = 0 }, tokenPaint, inherited = {}) {
  const paintColor = (value, opacity, current) => {
    const paint = tokenPaint && value?.toLowerCase() === "currentcolor" ? current : value;
    return tokenPaint?.(paint, opacity) ?? color(paint, opacity);
  };
  const { root, ids, styles } = xml(markup),
    rules = stylesheet(styles),
    dropped = new Set();
  const frame = newLayer("Frame", page, parent, x, y),
    layers = [frame];
  frame.name = root.a.id || root.a["aria-label"] || "SVG";
  frame.effects = [];
  frame.style.overflow = "visible";
  function computed(node) {
    const { a, tag } = node,
      fields = { ...a };
    for (const { selector, fields: rule } of rules) {
      if (
        selector === tag ||
        selector === "#" + a.id ||
        (selector[0] === "." && a.class?.split(/\s+/).includes(selector.slice(1)))
      )
        Object.assign(fields, rule);
    }
    return Object.assign(fields, declarations(a.style));
  }
  function gradient(node, seen = new Set()) {
    if (
      !node ||
      !["linearGradient", "radialGradient"].includes(node.tag) ||
      seen.has(node) ||
      seen.size >= 64
    )
      return;
    seen.add(node);
    const ref = node.a.href ?? node.a["xlink:href"];
    const base = ref?.startsWith("#") && gradient(ids.get(ref.slice(1)), seen);
    const stops = node.children
      .filter((c) => c.tag === "stop")
      .map((c) => {
        const s = computed(c);
        return {
          id: uid(),
          at: pct(s.offset ?? 0),
          color: paintColor(s["stop-color"], s["stop-opacity"]),
        };
      });
    return {
      type: node.tag === "linearGradient" ? "Linear" : "Radial",
      attrs: { ...base?.attrs, ...node.a },
      stops: stops.length ? stops : (base?.stops ?? []),
    };
  }
  const paintRef = (s) => gradient(ids.get(/^url\(\s*['"]?#([^'"\s)]+)['"]?\s*\)$/.exec(s)?.[1]));
  const unsupported = new Set(
    "image mask clipPath filter pattern foreignObject marker animate animateMotion animateTransform set".split(
      " ",
    ),
  );
  function inspect(node) {
    if (unsupported.has(node.tag)) dropped.add(node.tag);
    else node.children.forEach(inspect);
  }
  const view = viewport(root.a);
  let visits = 0,
    pathBytes = 0;
  function visit(node, m, inherited, alpha, depth, instance = false) {
    if (depth > 64) throw Error("SVG nesting exceeds 64.");
    if (++visits > 100000) throw Error("Too many SVG elements or references.");
    const { tag, a } = node;
    if (unsupported.has(tag)) {
      dropped.add(tag);
      return;
    }
    if (tag === "defs") {
      node.children.forEach(inspect);
      return;
    }
    if (["metadata", "title", "desc", "style"].includes(tag) || (tag === "symbol" && !instance)) return;
    const local = computed(node),
      s = { ...inherited, ...local };
    for (const key of Object.keys(local)) {
      if (local[key] === "inherit") s[key] = inherited[key];
    }
    if (local.display === "none") return;
    for (const key of ["clip-path", "mask", "filter", "marker-start", "marker-mid", "marker-end"])
      if (local[key] && local[key] !== "none") dropped.add(key);
    m = compose(m, transform(a.transform));
    alpha *= fraction(local.opacity);
    if (tag === "use") {
      const ref = a.href ?? a["xlink:href"];
      const target = ref?.startsWith("#") && ids.get(ref.slice(1));
      if (target) {
        let place = translate(length(a.x), length(a.y));
        if (target.tag === "symbol") place = compose(place, viewport({ ...target.a, ...a }).m);
        visit(target, compose(m, place), s, alpha, depth + 1, true);
      }
      return;
    }
    if (["svg", "symbol", "g", "a"].includes(tag)) {
      if (tag === "svg")
        m = compose(
          m,
          compose(node === root ? identity : translate(length(a.x), length(a.y)), viewport(a).m),
        );
      for (const child of node.children) visit(child, m, s, alpha, depth + 1);
      return;
    }
    if (["hidden", "collapse"].includes(s.visibility)) return;
    if (tag === "text") {
      if (layers.length > 5000) throw Error("SVG exceeds 5 000 shapes.");
      if (m[0] !== 1 || m[1] !== 0 || m[2] !== 0 || m[3] !== 1)
        dropped.add("text transform");
      if ([a.x, a.y].some(v => v && !Number.isFinite(length(v, NaN))) ||
          [a.dx, a.dy, a.rotate].some(v => v !== undefined))
        dropped.add("text positioning");
      const fontSize = length(s["font-size"], 16);
      const x = length(a.x), y = length(a.y) - (a.y === undefined ? 0 : fontSize);
      const layer = newLayer("Text", page, frame.id, m[0]*x + m[2]*y + m[4], m[1]*x + m[3]*y + m[5]);
      layer.text = "";
      layer.style.opacity = pct(alpha);
      layer.effects[0].fields.color = color(s.fill || "black", s["fill-opacity"]);
      const styleOf = fields => {
        const style = {};
        for (const key of inlineKeys) {
          if (key === "backgroundImage") continue;
          const value = fields[key === "color" ? "fill" : key.replace(/[A-Z]/g, c => "-" + c.toLowerCase())];
          if (value && localCssValue(value) && !/[;{}]/.test(value)) style[key] =
            ["fontSize", "letterSpacing"].includes(key) && /^-?[\d.]+$/.test(value) ? value + "px" : value;
        }
        if (!style.WebkitTextStroke && fields.stroke && fields.stroke !== "none" && localCssValue(fields.stroke))
          style.WebkitTextStroke = length(fields["stroke-width"], 1) + "px " + color(fields.stroke);
        const fill = paintRef(fields.fill);
        if (fill?.type === "Linear" && fill.stops.length === 2) {
          const [first, last] = fill.stops;
          if ([first, last].every(stop => /^#[0-9a-f]{6,8}$/i.test(stop.color)))
            style.backgroundImage = `linear-gradient(90deg, ${first.color}, ${last.color})`;
        }
        return style;
      };
      const base = styleOf(s);
      delete base.backgroundImage;
      delete base.color;
      delete base.WebkitTextStroke;
      Object.assign(layer.style, base);
      function append(span, inherited) {
        for (const part of span.parts) {
          if (typeof part === "string") {
            const start = layer.text.length;
            pathBytes += part.length;
            if (pathBytes > 16 * 1024 * 1024) throw Error("Expanded SVG exceeds 16 MB.");
            layer.text += part;
            if (part && Object.keys(inherited).length)
              (layer.runs ??= []).push({start, end: layer.text.length, style: inherited});
          } else {
            if (!part.parts) {
              if (!["title", "desc", "metadata"].includes(part.tag)) dropped.add(part.tag);
              continue;
            }
            if (part.tag === "a" && (part.a.href || part.a["xlink:href"])) dropped.add("text link");
            const fields = computed(part);
            if (fields.transform) dropped.add("text transform");
            const line = part.a.x === "0" && ["1em", "1.2em"].includes(part.a.dy);
            if (line && part.a.dy === "1.2em") layer.text += "\n";
            if ((part.a.x !== undefined || part.a.dy !== undefined) && !line ||
                [part.a.y, part.a.dx, part.a.rotate].some(v => v !== undefined))
              dropped.add("text positioning");
            append(part, {...inherited, ...styleOf(fields)});
          }
        }
      }
      append(node, {});
      layers.push(layer);
      return;
    }
    const source = shape(tag, a);
    if (!source) return;
    if (layers.length > 5000) throw Error("SVG exceeds 5 000 shapes.");
    pathBytes += source.length;
    if (pathBytes > 16 * 1024 * 1024) throw Error("Expanded SVG paths exceed 16 MB.");
    const original = normalizePath(source);
    const { d, x, y, width, height } = rebasePath(transformPath(original, m));
    const layer = newLayer("Vector", page, frame.id, x, y);
    layer.name = a.id || tag;
    layer.path = {
      d,
      width,
      height,
      fillRule: s["fill-rule"] === "evenodd" ? "evenodd" : "nonzero",
    };
    Object.assign(layer.style, {
      width: width + "px",
      height: height + "px",
      opacity: pct(alpha),
    });
    layer.effects = [];
    if (s.fill !== "none") {
      const fill = newEffect("Fill"),
        g = paintRef(s.fill);
      Object.assign(fill.fields, {
        color: paintColor(s.fill, undefined, s.color),
        opacity: pct(s["fill-opacity"]),
      });
      if (g?.stops.length) {
        const first = g.stops[0],
          last = g.stops.at(-1),
          v = g.attrs;
        Object.assign(fill.fields, {
          type: g.type,
          color: first.color,
          startAt: first.at,
          end: last.color,
          endAt: last.at,
        });
        fill.stops = g.stops.slice(1, -1);
        const coord = (n, defaultValue) =>
          n == null ? defaultValue : parseFloat(n) / (n.endsWith("%") ? 100 : 1);
        let dx = coord(v.x2, 1) - coord(v.x1, 0),
          dy = coord(v.y2, 0) - coord(v.y1, 0);
        if (v.gradientUnits === "userSpaceOnUse") {
          const vb = numbers(root.a.viewBox);
          const dimension = (n, k, defaultValue) =>
            n?.endsWith("%") || n == null
              ? coord(n, defaultValue) * (vb[k === 0 ? 2 : 3] || (k === 0 ? view.width : view.height) || 1)
              : length(n);
          dx = dimension(v.x2, 0, 1) - dimension(v.x1, 0, 0);
          dy = dimension(v.y2, 1, 0) - dimension(v.y1, 1, 0);
        }
        let basis = m;
        if (v.gradientUnits !== "userSpaceOnUse") {
          const box = rebasePath(original);
          basis = compose(m, [box.width, 0, 0, box.height, 0, 0]);
        }
        const [a, b, c, e] = compose(basis, transform(v.gradientTransform));
        fill.fields.angle =
          Number(((Math.atan2(a * dx + c * dy, -b * dx - e * dy) * 180) / Math.PI).toFixed(4)) + "deg";
      }
      layer.effects.push(fill);
    }
    if (s.stroke && s.stroke !== "none") {
      const stroke = newEffect("Stroke"),
        scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
      const first = paintRef(s.stroke)?.stops[0];
      Object.assign(stroke.fields, {
        color: paintColor(first?.color ?? s.stroke, s["stroke-opacity"], s.color),
        width: Math.max(0, length(s["stroke-width"], 1) * scale) + "px",
        cap: ["round", "square"].includes(s["stroke-linecap"]) ? s["stroke-linecap"] : "butt",
        join: ["round", "bevel"].includes(s["stroke-linejoin"]) ? s["stroke-linejoin"] : "miter",
        dash: numbers(s["stroke-dasharray"])
          .map((n) => Number((Math.max(0, n) * scale).toFixed(3)))
          .join(" "),
      });
      layer.effects.push(stroke);
    }
    layers.push(layer);
  }
  visit(root, identity, inherited, 1, 1);
  for (const [key, axis] of [
    ["width", "x"],
    ["height", "y"],
  ]) {
    const children = layers.slice(1);
    const min = children.length ? Math.min(...children.map((l) => l[axis])) : 0;
    if (!view[key]) for (const l of children) l[axis] -= min;
    frame.style[key] = (view[key] || Math.max(1, ...children.map((l) => l[axis] + (l.path?.[key] ?? (parseFloat(l.style[key]) || 16))))) + "px";
  }
  return { layers, root: frame.id, dropped: [...dropped] };
}
