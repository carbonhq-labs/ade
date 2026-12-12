import { validRuns } from "./textRuns.js";
import { normalizePath } from "./vectorPath.js";

export const tokenDefaults = {
  Color: "#1612f3",
  Opacity: "100%",
  Radius: "4px",
  Spacing: "8px",
  Container: "1024px",
  Breakpoint: "768px",
  "Font family": "Inter, sans-serif",
  "Font weight": "400",
  "Font size": "16px",
  "Line height": "1.5",
  "Letter spacing": "0px",
};
export const effectTypes = [
  "Fill",
  "Stroke",
  "Outline",
  "Border",
  "Shadow",
  "Inner shadow",
  "Filter",
  "Backdrop filter",
  "Text stroke",
];
export const styleKeys = new Set([
  "width",
  "height",
  "rotate",
  "opacity",
  "borderRadius",
  "borderTopLeftRadius",
  "borderTopRightRadius",
  "borderBottomLeftRadius",
  "borderBottomRightRadius",
  "mixBlendMode",
  "overflow",
  "display",
  "flexDirection",
  "alignItems",
  "justifyContent",
  "flexWrap",
  "gridTemplateColumns",
  "justifyItems",
  "gap",
  "padding",
  "fontFamily",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "letterSpacing",
  "textAlign",
  "fontStyle",
  "textDecoration",
  "textTransform",
]);
export const embeddedImage = /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
export function localCssValue(value) {
  return !/[\\]|\/\*|(?:url|src|image|image-set|paint|element|var|attr)\s*\(/i.test(value);
}
export const uid = () => crypto.randomUUID();
export const filterDefaults = {
  blur: "4px",
  brightness: "120%",
  contrast: "120%",
  grayscale: "100%",
  "hue-rotate": "90deg",
  invert: "100%",
  opacity: "50%",
  saturate: "150%",
  sepia: "100%",
  "drop-shadow": "0px 4px 8px #0006",
};
export const blendModes = [
  "normal",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
  "plus-lighter",
];
export function newEffect(kind) {
  let fields;
  switch (kind) {
    case "Fill":
      fields = {
        type: "Solid",
        opacity: "100%",
        color: "#dddddd",
        end: "#666666",
        angle: "90deg",
        image: "",
        fit: "cover",
      };
      break;
    case "Stroke":
      fields = { color: "#000000", width: "1px", cap: "butt", join: "miter", dash: "" };
      break;
    case "Filter":
    case "Backdrop filter":
      fields = {
        type: "blur",
        amount: "4px",
      };
      break;
    case "Border":
    case "Outline":
    case "Text stroke":
      fields = {
        color: "#222222",
        width: "1px",
        style: "solid",
        offset: "0px",
      };
      break;
    default:
      fields = {
        x: "0px",
        y: "4px",
        blur: "12px",
        spread: "0px",
        color: "#00000040",
      };
  }
  return {
    id: uid(),
    kind,
    enabled: true,
    fields,
  };
}
export const reactStarter = `export default function Component() {
  return (
    <div className="flex h-full items-center justify-center bg-white text-neutral-900">
      Hello from React
    </div>
  );
}
`;
// One TSX module per layer. The cap keeps a pasted bundle from passing as source.
export const maxReactSource = 512 * 1024;
// QuickJS has no TextEncoder. Count UTF-8 bytes without allocating an encoded copy.
export function validReactSource(source) {
  if (typeof source !== "string" || source.length > maxReactSource) return false;
  if (source.length * 3 <= maxReactSource) return true;
  let bytes = 0;
  for (const char of source) {
    const cp = char.codePointAt(0);
    bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (bytes > maxReactSource) return false;
  }
  return true;
}
export function duplicateLayer(doc, { id, count = 1, parent, x, y, offset }) {
  const source = doc.elements.find(layer => layer.id === id);
  if (!source) throw Error("Unknown layer: " + id);
  const target = parent == null ? null : doc.elements.find(layer => layer.id === parent);
  if (parent != null && target?.kind !== "Frame") throw Error("Choose a Frame parent.");
  if (!Number.isInteger(count) || count < 1 || count > 65535) throw Error("Invalid copy count.");
  if ((x == null) !== (y == null) || (x != null && (offset != null || !Number.isFinite(x) || !Number.isFinite(y))))
    throw Error("Choose --x and --y together or --offset DX,DY.");
  const parts = offset == null ? ["0", "0"] : offset.split(",");
  const [dx, dy] = parts.map(Number);
  if (parts.length !== 2 || parts.some(p => !p.trim()) || !Number.isFinite(dx) || !Number.isFinite(dy))
    throw Error("Use --offset DX,DY.");

  const children = new Map();
  for (const layer of doc.elements) {
    if (!children.has(layer.parent)) children.set(layer.parent, []);
    children.get(layer.parent).push(layer.id);
  }
  const ids = new Set([id]);
  for (const key of ids) for (const child of children.get(key) ?? []) ids.add(child);
  const originals = doc.elements.filter(layer => ids.has(layer.id));
  const copies = [];
  const layers = [];
  for (let n = 1; n <= count; n++) {
    const idMap = Object.fromEntries(originals.map(layer => [layer.id, uid()]));
    const effectIds = Object.create(null);
    const stopIds = Object.create(null);
    for (const original of originals) {
      const layer = JSON.parse(JSON.stringify(original));
      layer.id = idMap[original.id];
      layer.page = target?.page ?? source.page;
      if (original === source) {
        layer.parent = parent ?? source.parent;
        layer.x = x ?? source.x + n * dx;
        layer.y = y ?? source.y + n * dy;
        if (!Number.isFinite(layer.x) || !Number.isFinite(layer.y)) throw Error("Invalid copy position.");
      } else layer.parent = idMap[original.parent];
      effectIds[original.id] = Object.create(null);
      stopIds[original.id] = Object.create(null);
      for (const effect of layer.effects) {
        const stops = stopIds[original.id][effect.id] = Object.create(null);
        effect.id = effectIds[original.id][effect.id] = uid();
        for (const stop of effect.stops ?? []) stop.id = stops[stop.id] = uid();
      }
      layers.push(layer);
    }
    // Fresh UUIDs have fixed width. Only root coordinates can shorten later copies.
    if (n === 1 && count > 1 && (JSON.stringify(layers).length - 64) * count > 256 * 1024 * 1024)
      throw Error("These copies exceed the 256 MiB canvas document limit.");
    copies.push({ id: idMap[id], idMap, effectIds, stopIds });
  }
  const at = parent == null || parent === source.parent ? doc.elements.indexOf(source) + 1 : doc.elements.length;
  return { elements: doc.elements.slice(0, at).concat(layers, doc.elements.slice(at)), copies };
}

export function newLayer(kind, page, parent, x, y) {
  const fill = newEffect("Fill");
  fill.fields.color =
    kind === "Text" ? (parent ? "#202020" : "#fafafa") : kind === "Frame" ? "#ffffff" : "#b9b9be";
  const vector = kind === "Vector";
  const react = kind === "React";
  if (vector) fill.fields.color = "#d9d9d9";
  return {
    ...(vector && { path: { d: "", width: 1, height: 1, fillRule: "nonzero" } }),
    ...(react && { code: reactStarter }),
    id: uid(),
    page,
    parent,
    kind,
    name: kind,
    text: kind === "Text" ? "Text" : "",
    x,
    y,
    effects: vector ? [fill, newEffect("Stroke")] : react ? [] : [fill],
    style: {
      width: vector ? "1px" : kind === "Frame" ? "375px" : react ? "320px" : "120px",
      height: vector ? "1px" : kind === "Frame" ? "300px" : kind === "Text" ? "fit-content" : react ? "200px" : "80px",
      rotate: "0deg",
      opacity: "100%",
      borderRadius: "0px",
      mixBlendMode: "normal",
      overflow: kind === "Frame" || react ? "hidden" : "visible",
      display: "block",
      flexDirection: "column",
      alignItems: "flex-start",
      justifyContent: "flex-start",
      gap: "0px",
      padding: "0px",
      fontFamily: "system-ui",
      fontSize: "16px",
      fontWeight: "400",
      lineHeight: "1.4",
      letterSpacing: "0px",
      textAlign: "left",
    },
  };
}
export function flowDisplay(display) {
  if (display === "flex" || display === "inline-flex") return "flex";
  if (display === "grid" || display === "inline-grid") return "grid";
  return null;
}
export function pixels(value) {
  return typeof value === "string" && /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?px$/i.test(value)
    ? Number(value.slice(0, -2))
    : NaN;
}
export function validDash(value) {
  return (
    value === "" ||
    (typeof value === "string" &&
      value.split(/ +/).every((v) => /^(?:\d+\.?\d*|\.\d+)$/.test(v) && Number.isFinite(Number(v))))
  );
}
function validStroke(f) {
  return (
    Object.keys(f).every((k) => ["width", "cap", "join", "color", "dash"].includes(k)) &&
    Number.isFinite(pixels(f.width)) &&
    ["butt", "round", "square"].includes(f.cap) &&
    ["miter", "round", "bevel"].includes(f.join) &&
    validDash(f.dash) &&
    !!f.color
  );
}
// `normalized` holds the paths this read already found normalized: a canvas repeats a few hundred
// icons across thousands of vectors, and normalizing each again was a third of a large read (#400).
function validPath(l, normalized) {
  if (l.kind !== "Vector") return !Object.hasOwn(l, "path");
  const p = l.path;
  return (
    p &&
    [p.width, p.height].every((n) => Number.isFinite(n) && n > 0) &&
    pixels(l.style.width) === p.width &&
    pixels(l.style.height) === p.height &&
    ["nonzero", "evenodd"].includes(p.fillRule) &&
    (normalized.has(p.d) || (normalizePath(p.d) === p.d && !!normalized.add(p.d)))
  );
}
export function readDocument(raw) {
  const doc = JSON.parse(raw);
  if (doc?.version !== 1 || !Array.isArray(doc.elements)) throw Error("Unsupported canvas format.");
  doc.pages ??= [
    {
      id: "page-1",
      name: "Page 1",
      background: "#282828",
    },
  ];
  doc.tokens ??= [];
  const validId = (id) => typeof id === "string" && id.length > 0;
  const strings = (record) =>
    record != null &&
    typeof record === "object" &&
    !Array.isArray(record) &&
    Object.values(record).every((v) => typeof v === "string");
  const unique = (items) => new Set(items.map((i) => i.id)).size === items.length;
  const normalized = new Set();
  const validEffect = (e) =>
    e &&
    validId(e.id) &&
    effectTypes.includes(e.kind) &&
    typeof e.enabled === "boolean" &&
    strings(e.fields) &&
    (e.kind !== "Stroke" || validStroke(e.fields)) &&
    Object.entries(e.fields).every(([key, value]) =>
      key === "image" ? !value || embeddedImage.test(value) : localCssValue(value),
    ) &&
    (e.stops === undefined ||
      (Array.isArray(e.stops) &&
        e.stops.every(
          (s) =>
            s &&
            validId(s.id) &&
            typeof s.color === "string" &&
            typeof s.at === "string" &&
            localCssValue(s.color) &&
            localCssValue(s.at),
        ) &&
        unique(e.stops)));
  if (
    !Array.isArray(doc.pages) ||
    !doc.pages.length ||
    !Array.isArray(doc.tokens) ||
    !doc.pages.every(
      (p) =>
        p &&
        validId(p.id) &&
        (p.icon === undefined || pageIcons.includes(p.icon)) &&
        typeof p.name === "string" &&
        typeof p.background === "string" &&
        localCssValue(p.background) &&
        (p.strokes === undefined ||
          (Array.isArray(p.strokes) &&
            p.strokes.every(
              (s) =>
                s &&
                validId(s.id) &&
                Array.isArray(s.points) &&
                s.points.length > 0 &&
                s.points.every((pt) => Array.isArray(pt) && pt.length === 2 && pt.every(Number.isFinite)),
            ) &&
            unique(p.strokes))) &&
        (p.comments === undefined ||
          (Array.isArray(p.comments) &&
            p.comments.every(
              (c) =>
                c &&
                validId(c.id) &&
                Number.isFinite(c.x) &&
                Number.isFinite(c.y) &&
                typeof c.text === "string" &&
                (c.status === undefined || ["open", "resolved"].includes(c.status)) &&
                (c.author == null || typeof c.author === "string") &&
                (c.timestamp == null || typeof c.timestamp === "string") &&
                (c.replies === undefined || (Array.isArray(c.replies) && c.replies.every(r =>
                  r && typeof r.text === "string" && typeof r.author === "string" &&
                  typeof r.timestamp === "string"))),
            ) &&
            unique(p.comments))) &&
        (p.opacity === undefined || (typeof p.opacity === "string" && localCssValue(p.opacity))),
    ) ||
    !doc.tokens.every(
      (t) =>
        t &&
        validId(t.id) &&
        Object.hasOwn(tokenDefaults, t.kind) &&
        typeof t.value === "string" &&
        localCssValue(t.value) &&
        typeof t.name === "string",
    ) ||
    !doc.elements.every(
      (l) =>
        l &&
        validId(l.id) &&
        (l.parent === null || validId(l.parent)) &&
        typeof l.name === "string" &&
        typeof l.text === "string" &&
        (l.group === undefined || (l.group === true && l.kind === "Frame")) &&
        (l.runs === undefined || (l.kind === "Text" && validRuns(l.text, l.runs))) &&
        Number.isFinite(l.x) &&
        Number.isFinite(l.y) &&
        ["Frame", "Rectangle", "Text", "Vector", "Video", "React"].includes(l.kind) &&
        (l.kind === "React"
          ? validReactSource(l.code)
          : l.code === undefined) &&
        (l.css === undefined || (l.kind === "React" && validReactSource(l.css))) &&
        (l.kind === "Video"
          ? typeof l.video === "string" && /^data:video\/(?:mp4|webm|quicktime);base64,[A-Za-z0-9+/]+={0,2}$/.test(l.video)
          : l.video === undefined) &&
        (l.poster === undefined || (l.kind === "Video" && typeof l.poster === "string" && embeddedImage.test(l.poster))) &&
        (l.shape === undefined || (l.kind === "Vector" && ["Polygon", "Star"].includes(l.shape?.kind)
          && Number.isInteger(l.shape.count) && l.shape.count >= 3 && l.shape.count <= 1024)) &&
        strings(l.style) &&
        validPath(l, normalized) &&
        Object.entries(l.style).every(([key, value]) => styleKeys.has(key) && localCssValue(value)) &&
        Array.isArray(l.effects) &&
        l.effects.every(validEffect) &&
        unique(l.effects),
    ) ||
    !unique(doc.tokens)
  )
    throw Error("This canvas contains unsupported data.");
  const layers = new Map(doc.elements.map((l) => [l.id, l]));
  const pages = new Set(doc.pages.map((p) => p.id));
  if (doc.dividers !== undefined && !(Array.isArray(doc.dividers) && unique(doc.dividers) &&
    doc.dividers.every((d, i) => d && validId(d.id) && !pages.has(d.id) &&
      Number.isSafeInteger(d.index) && d.index >= 0 && (!i || d.index > doc.dividers[i - 1].index))))
    throw Error("Invalid canvas page dividers.");
  if (layers.size !== doc.elements.length || pages.size !== doc.pages.length)
    throw Error("Duplicate canvas identifiers.");
  for (const layer of layers.values()) {
    if (!pages.has(layer.page)) throw Error("Missing canvas page.");
    const visited = new Set([layer.id]);
    let parent = layer.parent;
    while (parent != null) {
      const container = layers.get(parent);
      if (visited.has(parent) || container?.kind !== "Frame" || container.page !== layer.page)
        throw Error("Invalid layer hierarchy.");
      visited.add(parent);
      parent = container.parent;
    }
  }
  for (const page of doc.pages) {
    for (const pin of page.comments ?? []) {
      pin.status ??= "open";
      pin.replies ??= [];
      pin.author ??= null;
      pin.timestamp ??= null;
    }
  }
  return doc;
}
export const pageIcons = ["flag", "globe", "pen"];

export function pageEntries(doc) {
  const entries = doc.pages.map(page => ({ id: page.id, page }));
  for (const { id, index } of doc.dividers ?? []) entries.splice(index, 0, { id, kind: "divider" });
  return entries;
}

export function arrangePages(doc, entries) {
  const pages = [], dividers = [];
  for (const [index, entry] of entries.entries()) {
    if (entry.page) pages.push(entry.page);
    else dividers.push({ id: entry.id, index });
  }
  return { ...doc, pages, dividers };
}

export function movePage(doc, id, position) {
  const entries = pageEntries(doc);
  const page = entries.find(entry => entry.id === id && entry.page);
  if (!page) throw Error("Unknown page: " + id);
  const rest = entries.filter(entry => entry !== page);
  const { before, after, index } = position;
  if ([before, after, index].filter(value => value != null).length !== 1)
    throw Error("Choose one destination.");
  let at = index;
  if (at == null) {
    const anchor = before ?? after;
    if (anchor === id) return doc;
    at = rest.findIndex(entry => entry.id === anchor);
    if (at < 0) throw Error("Unknown destination: " + anchor);
    if (after != null) at++;
  }
  if (!Number.isInteger(at) || at < 0 || at > rest.length) throw Error("Invalid page index.");
  rest.splice(at, 0, page);
  return arrangePages(doc, rest);
}

export function resolve(value, tokens) {
  return value?.startsWith("@") ? (tokens.find((t) => "@" + t.id === value)?.value ?? "") : value;
}
export function percent(value) {
  return value.endsWith("%") ? value : Number.isFinite(Number(value)) ? Number(value) * 100 + "%" : value;
}
export function removeToken(doc, token) {
  const detach = (v) => (v === "@" + token.id ? token.value : v);
  const fields = (record) => Object.fromEntries(Object.entries(record).map(([k, v]) => [k, detach(v)]));
  return {
    ...doc,
    tokens: doc.tokens.filter((t) => t.id !== token.id),
    pages: doc.pages.map((p) => ({
      ...p,
      background: detach(p.background),
      opacity: p.opacity && detach(p.opacity),
    })),
    elements: doc.elements.map((l) => ({
      ...l,
      style: fields(l.style),
      effects: l.effects.map((e) => ({
        ...e,
        fields: fields(e.fields),
        stops: e.stops?.map((s) => ({
          ...s,
          color: detach(s.color),
        })),
      })),
    })),
  };
}

export const presets = {
  Phone: { "iPhone 16": [393, 852], "Android compact": [360, 800] },
  Tablet: { "iPad mini": [744, 1133], "iPad Pro 13″": [1032, 1376] },
  Desktop: {
    "MacBook Air": [1280, 832],
    "MacBook Pro 14″": [1512, 982],
    "MacBook Pro 16″": [1728, 1117],
    "iMac 24″": [2240, 1260],
    "Studio Display 27″": [2560, 1440],
    "Full HD": [1920, 1080],
    Wireframe: [1440, 1024],
  },
  Presentation: { "16:9": [1920, 1080], "4:3": [1024, 768] },
  Smartwatch: { "Apple Watch": [198, 242] },
  Paper: { A4: [794, 1123], "US Letter": [816, 1056] },
  "Social media": { Square: [1080, 1080], Story: [1080, 1920] },
};
