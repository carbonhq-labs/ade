import { layerStructure } from "./layerStructure.js";
import { validRuns, styleRange } from "./textRuns.js";
import { importFigma } from "./figmaImport.js";
import { importSvg } from "./svgImport.js";
import { exportSvg } from "./svgExport.js";
import {
  duplicateLayer,
  pageEntries, pageIcons, movePage, arrangePages,
  styleKeys,
  effectTypes,
  presets,
  pixels,
  newEffect,
  newLayer,
  readDocument,
  removeToken,
  resolve,
  validReactSource,
  tokenDefaults,
  uid,
} from "./model.js";
import { normalizePath, rebasePath, resizePath } from "./vectorPath.js";
import { normalizeToken, parseTokens } from "./tokenModel.js";
import { compileReact } from "./reactCompile";

function item(items, id) {
  const found = items.find((entry) => entry.id === id);
  if (!found) throw Error("Unknown Canvas ID: " + id);
  return found;
}

function remove(items, id) {
  items.splice(items.indexOf(item(items, id)), 1);
}

function subtree(doc, root) {
  const ids = new Set([root]);
  for (const id of ids) {
    for (const layer of doc.elements) if (layer.parent === id) ids.add(layer.id);
  }
  return ids;
}

function pageAction(doc, a) {
  if (a.op === "list") return pageEntries(doc).map(entry => {
    if (!entry.page) return entry;
    return "kind" in entry.page ? { ...entry.page, kind: "page" } : entry.page;
  });
  if (a.op === "move") {
    Object.assign(doc, movePage(doc, a.id, a));
    return { id: a.id };
  }
  if (a.op === "divider") {
    const entries = pageEntries(doc);
    if (a.action === "add") {
      const at = a.after == null ? entries.length : entries.indexOf(item(entries, a.after)) + 1;
      const divider = { id: uid(), kind: "divider" };
      entries.splice(at, 0, divider);
      Object.assign(doc, arrangePages(doc, entries));
      return divider;
    }
    if (a.action !== "remove" || item(entries, a.id).page) throw Error("Choose a divider.");
    remove(entries, a.id);
    Object.assign(doc, arrangePages(doc, entries));
    return { id: a.id };
  }
  if (a.op === "add") {
    const page = { id: uid(), name: a.name, background: "#282828" };
    doc.pages.push(page);
    return page;
  }
  const page = item(doc.pages, a.id);
  switch (a.op) {
    case "icon":
      if (a.icon === "none") delete page.icon;
      else if (pageIcons.includes(a.icon)) page.icon = a.icon;
      else throw Error("Choose " + pageIcons.join(", ") + " or none.");
      break;
    case "rename":
      page.name = a.name;
      break;
    case "paint":
      page.background = a.background;
      if (a.opacity != null) page.opacity = a.opacity;
      break;
    case "remove":
      if (doc.pages.length === 1) throw Error("Keep at least one canvas page.");
      Object.assign(doc, arrangePages(doc, pageEntries(doc).filter(entry => entry.id !== a.id)));
      doc.elements = doc.elements.filter((layer) => layer.page !== a.id);
      break;
    default:
      throw Error("Unknown page action.");
  }
  return { id: page.id };
}


function setPath(layer, d) {
  if (!layer.path) throw Error("Choose a Vector layer.");
  const box = rebasePath(normalizePath(d));
  delete layer.shape;
  layer.path = { d: box.d, width: box.width, height: box.height, fillRule: layer.path.fillRule };
  layer.x += box.x;
  layer.y += box.y;
  layer.style.width = box.width + "px";
  layer.style.height = box.height + "px";
}

function layerAction(doc, a) {
  if (a.op === "presets") return presets;
  if (a.op === "list") return doc.elements.filter((layer) => !a.page || layer.page === a.page);
  if (a.op === "add") {
    const layer = newLayer(a.kind, a.page, a.parent, a.x ?? 0, a.y ?? 0);
    if (a.kind === "Vector" && a.path == null) throw Error("Vector requires --path.");
    if (a.kind === "Vector") setPath(layer, a.path);
    else if (a.path != null) throw Error("--path requires a Vector layer.");
    if (a.name != null) layer.name = a.name;
    doc.elements.push(layer);
    return { id: layer.id };
  }
  if (a.op === "duplicate") {
    const { elements, copies } = duplicateLayer(doc, a);
    doc.elements = elements;
    return { copies };
  }
  const l = item(doc.elements, a.id);
  switch (a.op) {
    case "rename":
      l.name = a.name;
      break;
    case "styled-text":
    case "text":
      if (l.kind !== "Text") throw Error("Choose a text layer.");
      if (a.runs != null) {
        const runs = JSON.parse(a.runs);
        if (!validRuns(a.text, runs)) throw Error("Invalid inline text runs.");
        l.runs = runs;
      } else delete l.runs;
      l.text = a.text;
      break;
    case "text-range":
      if (l.kind !== "Text") throw Error("Choose a text layer.");
      l.runs = styleRange(l, a.start, a.end, JSON.parse(a.style));
      break;
    case "move":
      l.x = a.x;
      l.y = a.y;
      break;
    case "nudge":
      l.x += a.dx;
      l.y += a.dy;
      break;
    case "preset": {
      const size = Object.values(presets).find((group) => Object.hasOwn(group, a.name))?.[a.name];
      if (!size || l.kind !== "Frame") throw Error("Choose a named preset and a frame.");
      Object.assign(l.style, { width: size[0] + "px", height: size[1] + "px" });
      break;
    }
    case "path":
      setPath(l, a.d);
      break;
    case "code": {
      if (l.kind !== "React") throw Error("Choose a React layer.");
      // Refuse what cannot compile, so the agent reads the error here rather than on the board.
      if (!validReactSource(a.code)) throw Error("Provide TSX source of at most 512 KiB.");
      const compiled = compileReact(a.code);
      if (!compiled.ok) {
        const { line, column, message } = compiled.error;
        throw Error(line ? `Line ${line}${column ? ":" + column : ""}: ${message}` : message);
      }
      l.code = a.code;
      return { id: l.id, packages: compiled.packages, stylesheets: compiled.stylesheets };
    }
    case "css":
      if (l.kind !== "React") throw Error("Choose a React layer.");
      if (a.clear && a.css != null) throw Error("Choose CSS or --clear.");
      if (!a.clear && !validReactSource(a.css)) throw Error("Provide CSS of at most 512 KiB or use --clear.");
      if (a.clear) delete l.css;
      else l.css = a.css;
      break;
    case "resize":
      Object.assign(l.style, { width: a.width, height: a.height });
      break;
    case "parent":
      l.parent = a.parent;
      break;
    case "style": {
      let entries;
      if (a.property.includes("=")) {
        entries = [a.property, ...(a.value == null ? [] : [a.value]), ...(a.pairs ?? [])].map(pair => {
          const at = pair.indexOf("=");
          if (at < 1 || at === pair.length - 1) throw Error("Expected property=value: " + pair);
          return [pair.slice(0, at), pair.slice(at + 1)];
        });
      } else {
        if (a.value == null || a.pairs?.length) throw Error("Use PROPERTY VALUE or PROPERTY=VALUE pairs.");
        entries = [[a.property, a.value]];
      }
      for (const [key, value] of entries) {
        if (!styleKeys.has(key)) throw Error("Unsupported style property: " + key);
        l.style[key] = value;
      }
      if (l.path && entries.some(([key]) => key === "width" || key === "height"))
        l.path = resizePath(l.path, pixels(l.style.width), pixels(l.style.height));
      break;
    }
    case "remove": {
      const ids = subtree(doc, l.id);
      doc.elements = doc.elements.filter((layer) => !ids.has(layer.id));
      break;
    }
    default:
      throw Error("Unknown layer action.");
  }
  if (l.path && a.op === "resize") {
    l.path = resizePath(l.path, pixels(l.style.width), pixels(l.style.height));
  }
  return { id: l.id };
}

function effectAction(doc, a, input) {
  const effects = item(doc.elements, a.layer).effects;
  if (a.op === "list") return effects;
  if (a.op === "add") {
    if (a.kind === "Stroke" && item(doc.elements, a.layer).kind !== "Vector")
      throw Error("Stroke requires a Vector layer.");
    if (a.kind === "Text stroke" && item(doc.elements, a.layer).kind !== "Text")
      throw Error("Text stroke requires a text layer.");
    if (["Outline", "Text stroke"].includes(a.kind) && effects.some((e) => e.kind === a.kind))
      throw Error("This layer already has that effect.");
    if (!effectTypes.includes(a.kind)) throw Error("Unknown effect kind.");
    const effect = newEffect(a.kind);
    effects.unshift(effect);
    return { id: effect.id };
  }
  const e = item(effects, a.id);
  switch (a.op) {
    case "kind":
      if (item(doc.elements, a.layer).path && ["Shadow","Inner shadow"].includes(e.kind)) throw Error("Vector shadows cannot switch kind.");
      if (![["Shadow", "Inner shadow"], ["Filter", "Backdrop filter"]].some(pair => pair.includes(e.kind) && pair.includes(a.kind)))
        throw Error("Choose a compatible shadow or filter kind.");
      e.kind = a.kind;
      break;
    case "set":
      if (["constructor", "__proto__", "prototype"].includes(a.field)) throw Error("Unknown effect field.");
      if (e.kind === "Stroke" && a.field === "color" && a.value.startsWith("@")) {
        const token = doc.tokens.find((t) => "@" + t.id === a.value);
        if (token?.kind !== "Color") throw Error("Choose a Color token.");
      }
      e.fields[a.field] = a.value;
      break;
    case "image":
      if (e.kind !== "Fill") throw Error("Choose a fill effect.");
      Object.assign(e.fields, { type: "Image", image: input });
      break;
    case "enable":
    case "disable":
      e.enabled = a.op === "enable";
      break;
    case "move":
      if (a.index >= effects.length) throw Error("Effect index is out of range.");
      remove(effects, e.id);
      effects.splice(a.index, 0, e);
      break;
    case "remove":
      remove(effects, e.id);
      break;
    case "add-stop": {
      const stop = { id: uid(), color: a.color, at: a.at };
      (e.stops ??= []).push(stop);
      e.stops.sort((a, b) => parseFloat(a.at) - parseFloat(b.at));
      return { id: stop.id };
    }
    case "set-stop":
      Object.assign(item(e.stops ?? [], a.stop), { color: a.color, at: a.at });
      e.stops.sort((a, b) => parseFloat(a.at) - parseFloat(b.at));
      break;
    case "remove-stop":
      remove(e.stops ?? [], a.stop);
      break;
    default:
      throw Error("Unknown effect action.");
  }
  return { id: e.id };
}

function tokenAction(doc, a, input) {
  if (a.op === "list")
    return doc.tokens.filter((t) => t.name.toLowerCase().includes((a.query ?? "").toLowerCase()));
  if (a.op === "import") {
    const incoming = parseTokens(input, (source) => JSON.parse(globalThis.parseCanvasYaml(source)));
    if (!incoming.length) throw Error("No supported tokens found.");
    const ids = [];
    for (const token of incoming) {
      if (doc.tokens.some((t) => t.name === token.name && t.kind === token.kind)) continue;
      doc.tokens.push(token);
      ids.push(token.id);
    }
    return { ids };
  }
  if (a.op === "add") {
    if (!Object.hasOwn(tokenDefaults, a.kind)) throw Error("Unknown token kind.");
    const token = { id: uid(), kind: a.kind, name: a.name, value: normalizeToken(a.kind, a.value) };
    doc.tokens.push(token);
    return { id: token.id };
  }
  const t = item(doc.tokens, a.id);
  switch (a.op) {
    case "rename":
      t.name = a.name;
      break;
    case "set":
      t.value = normalizeToken(t.kind, a.value);
      break;
    case "duplicate": {
      const copy = { ...t, id: uid(), name: t.name + " copy" };
      doc.tokens.push(copy);
      return { id: copy.id };
    }
    case "apply":
      return layerAction(doc, { op: "style", id: a.layer, property: a.property, value: "@" + t.id });
    case "remove":
      Object.assign(doc, removeToken(doc, t));
      break;
    default:
      throw Error("Unknown token action.");
  }
  return { id: t.id };
}

function commentAction(doc, a, author) {
  const pages = a.page != null ? [item(doc.pages, a.page)] : doc.pages;
  if (a.op === "list") {
    const status = a.status ?? "open";
    if (!["open", "resolved", "all"].includes(status)) throw Error("Unknown thread status.");
    return pages.flatMap(page => (page.comments ?? [])
      .filter(pin => status === "all" || pin.status === status)
      .map(pin => ({ ...pin, page: page.id })));
  }
  if (a.op === "add") {
    const pin = { id: uid(), x: a.x, y: a.y, text: a.text, author,
      timestamp: new Date().toISOString(), status: "open", replies: [] };
    (pages[0].comments ??= []).push(pin);
    return { id: pin.id };
  }
  const matches = pages.filter(page => page.comments?.some(pin => pin.id === a.id));
  if (matches.length > 1) throw Error("Comment ID occurs on multiple pages. Pass --page PAGE_ID.");
  const [page] = matches;
  if (!page) throw Error("Unknown comment: " + a.id);
  const pin = item(page.comments, a.id);
  switch (a.op) {
    case "show": return { ...pin, page: page.id };
    case "edit": pin.text = a.text; break;
    case "remove": remove(page.comments, a.id); break;
    case "resolve": pin.status = "resolved"; break;
    case "reopen": pin.status = "open"; break;
    case "reply":
      if (!a.text.trim()) throw Error("Enter a reply.");
      pin.replies.push({ text: a.text, author, timestamp: new Date().toISOString() });
      break;
    default: throw Error("Unknown comment action.");
  }
  return { id: pin.id };
}

function strokeAction(doc, a) {
  const p = item(doc.pages, a.page);
  if (a.op === "list") return p.strokes ?? [];
  const items = (p.strokes ??= []);
  if (a.op === "erase") {
    remove(items, a.id);
    return { id: a.id };
  }
  const entry = { id: uid(), points: JSON.parse(a.points) };
  items.push(entry);
  return { id: entry.id };
}

export function execute(raw, command, input) {
  const doc = readDocument(raw);
  const { group, args } = JSON.parse(command);
  let data;
  switch (group) {
    case "export-svg":
      return JSON.stringify({ data: { markup: exportSvg(doc, args.id) } });
    case "import-figma": {
      item(doc.pages, args.page);
      const { layers, tokens, root, warnings } = importFigma(JSON.parse(input), args);
      doc.elements.push(...layers);
      doc.tokens.push(...tokens);
      data = { root, layers: layers.map(l => l.id), warnings };
      break;
    }
    case "import-svg": {
      const { layers, root, dropped } = importSvg(args.markup, args);
      doc.elements.push(...layers);
      data = { root, layers: layers.map(l => l.id), dropped };
      break;
    }
    case "fonts": {
      const families = new Set();
      const layers = new Map(doc.elements.map(layer => [layer.id, layer]));
      for (const layer of doc.elements.filter(layer => layer.kind === "Text")) {
        let stack;
        for (let current = layer; current; current = layers.get(current.parent)) {
          stack = resolve(current.style.fontFamily, doc.tokens)?.trim();
          if (stack && !/^(inherit|unset|revert|revert-layer)$/i.test(stack)) break;
          stack = "";
        }
        if (stack?.toLowerCase() === "initial") stack = "serif";
        for (const match of (stack ?? "").matchAll(/"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^,'"]+)/g)) {
          const family = (match[1] ?? match[2] ?? match[3]).trim();
          if (family) families.add(family);
        }
      }
      return JSON.stringify({ data: { families: [...families] } });
    }
    case "read":
      return JSON.stringify({ data: doc });
    case "page":
      data = pageAction(doc, args);
      break;
    case "layer":
      if (["tree", "find", "info"].includes(args.op) || (args.op === "list" && args.parent != null)) {
        return JSON.stringify({ data: layerStructure(doc, args) });
      }
      data = layerAction(doc, args);
      break;
    case "effect":
      data = effectAction(doc, args, input);
      break;
    case "token":
      data = tokenAction(doc, args, input);
      break;
    case "stroke":
      data = strokeAction(doc, args);
      break;
    case "comment":
      data = commentAction(doc, args, input || "user");
      break;
    default:
      throw Error("Unknown document action.");
  }
  if (args.op === "list" || args.op === "presets" || (group === "comment" && args.op === "show")) return JSON.stringify({ data });
  const content = JSON.stringify(doc, null, 2) + "\n";
  readDocument(content);
  return JSON.stringify({ data, content });
}
