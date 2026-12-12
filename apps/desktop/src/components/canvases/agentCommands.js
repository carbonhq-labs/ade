import { importHtml } from "./htmlImport.js";
import sansFaces from "../../assets/fonts/carbon-sans.css?inline";
import legacySansFaces from "@fontsource-variable/geist/index.css?inline";
import monoFaces from "@fontsource-variable/geist-mono/index.css?inline";
import { boardLayerStyle, degrees, duplicateLayer, localCssValue, readDocument, usesFlow } from "./document";
import { checkCanvasImportSize } from "./canvasSave";
import { execute } from "./documentCommands";
import { alignedOffset, columnsValue, flipVector, flowOf, gapPatch, paddingPatch, padPatch, rotated, sizingOf, switchFlow, withSizing } from "./layoutModel";
import { changeShapeCount, isShapeTool, newShape } from "./shapeTools";
import { pencilFit } from "./pencilFit";
import { dragHandle, drawnVector, editablePaths, editedLayer, split, sub, togglePoint, translate } from "./vectorEdit";
import { editLayer } from "./layerEdit";
import { measureExport } from "./measureExport";
import { exportCode, fillImage } from "./codeExport";
import { exportSvg } from "./svgExport";
import { fitMedia, importMedia } from "./mediaImport";
import { selectionPaint, replacePaint } from "./selectionPaint";
import { effectKinds, strokeKinds, reorder } from "./effectOrder";
import { colorKey, withAlpha } from "./paintColor";

function requireValue(ok, message) {
  if (!ok) throw Error(message);
}

function result(doc, data) {
  const content = JSON.stringify(doc, null, 2) + "\n";
  readDocument(content);
  return JSON.stringify({ data, content });
}

function selected(doc, id) {
  const layer = doc.elements.find(l => l.id === id);
  requireValue(layer, "Unknown layer: " + id);
  return layer;
}

function lengthField(input, property, kind, tokens) {
  let value = input.trim();
  if (value.startsWith("@")) {
    requireValue(tokens.some(t => "@" + t.id === value && t.kind === kind), "Choose a " + kind + " token.");
    return value;
  }
  if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(value)) value += "px";
  requireValue(localCssValue(value) && CSS.supports(property, value), "Invalid " + property + " value.");
  return value;
}

function setCount(layer, count) {
  requireValue(layer.shape, "Choose a star or polygon.");
  requireValue(Number.isInteger(count) && count >= 3 && count <= 1024, "Choose a count from 3 to 1024.");
  return changeShapeCount(layer, count);
}

function draw(doc, a) {
  let layer;
  if (a.op === "shape") {
    requireValue(isShapeTool(a.kind), "Unknown shape.");
    const open = a.kind === "Line" || a.kind === "Arrow";
    layer = newShape(a.kind, a.page, a.parent, a, { x: a.width ?? 100, y: a.height ?? (open ? 0 : 100) });
    if (a.count != null) layer = setCount(layer, a.count);
  } else if (a.op === "pen") {
    const paths = editablePaths(a.path);
    requireValue(paths.length && paths.every(p => p.points.length >= 2), "Draw at least two anchors per path.");
    layer = drawnVector(a.page, a.parent, paths, paths.length - 1, false);
  } else {
    const samples = JSON.parse(a.points);
    requireValue(Array.isArray(samples) && samples.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)), "Use [x,y] samples.");
    requireValue(a.zoom > 0 && Number.isFinite(a.zoom), "Zoom must be positive.");
    const path = pencilFit(samples.map(([x,y]) => ({ x, y })), a.zoom);
    requireValue(path.points.length >= 2, "Draw at least two distinct points.");
    layer = drawnVector(a.page, a.parent, [path], 0, true);
  }
  doc.elements.push(layer);
  return result(doc, { id: layer.id });
}

function editPoint(doc, layer, paths, a) {
  const path = paths[a.subpath], p = path?.points[a.index];
  requireValue(p, "Unknown subpath or anchor index.");
  switch (a.operation) {
    case "handle-in": case "handle-out": case "move": {
      requireValue(Number.isFinite(a.x) && Number.isFinite(a.y), "Provide X and Y in local path coordinates.");
      const dest = { x: a.x, y: a.y };
      if (a.operation === "move") path.points[a.index] = translate(p, sub(dest, p));
      else dragHandle(p, a.operation === "handle-in" ? "in" : "out", dest, a.independent);
      break;
    }
    case "toggle": togglePoint(path, a.index); break;
    case "split": {
      const next = path.points[a.index + 1] ?? (path.closed && path.points[0]);
      const t = a.x ?? 0.5;
      requireValue(next && t > 0 && t < 1, "Choose a segment and a fraction between 0 and 1.");
      path.points.splice(a.index + 1, 0, split(p, next, t));
      break;
    }
    case "remove":
      path.points.splice(a.index, 1);
      if (path.points.length < 2) paths.splice(a.subpath, 1);
      break;
    default: throw Error("Unknown point operation.");
  }
  if (paths.length) return editLayer(doc, layer, l => editedLayer(l, paths));
  return { ...doc, elements: doc.elements.filter(l => l.id !== layer.id) };
}

function alpha(value, percent, tokens) {
  requireValue(Number.isFinite(percent) && percent >= 0 && percent <= 100, "Choose a percentage from 0 to 100.");
  requireValue(!value?.startsWith("@"), "Detach the linked token before changing opacity.");
  const next = withAlpha(value, tokens, percent);
  requireValue(next, "Choose a paint with a color.");
  return next;
}

function effectEdit(doc, a) {
  const layer = selected(doc, a.layer);
  const effect = layer.effects.find(e => e.id === a.id);
  requireValue(effect, "Unknown effect.");
  if (a.op === "opacity") {
    if (effect.kind === "Fill") {
      requireValue(!effect.fields.opacity?.startsWith("@"), "Detach the opacity token before changing opacity.");
      requireValue(a.percent >= 0 && a.percent <= 100, "Choose a percentage from 0 to 100.");
      effect.fields.opacity = a.percent + "%";
    } else {
      requireValue(strokeKinds(layer).includes(effect.kind), "Choose a fill or stroke.");
      effect.fields.color = alpha(effect.fields.color, a.percent, doc.tokens);
    }
  } else {
    const kinds = [["Fill"], strokeKinds(layer), effectKinds(layer)].find(group => group.includes(effect.kind));
    requireValue(kinds, "This effect is outside the inspector sections for this layer.");
    const rows = layer.effects.filter(e => kinds.includes(e.kind));
    requireValue(Number.isInteger(a.index) && rows[a.index], "Section index is out of range.");
    layer.effects = reorder(layer.effects, kinds, rows.indexOf(effect), a.index);
  }
  return result(doc, { id: effect.id });
}

/**
 * The headless board can't run components, so a React layer that hugs its content
 * measures as nothing. Refuse when one could change the answer, rather than report zero.
 */
function validateMeasurement(doc, requested, exporting) {
  const hugs = l => l.kind === "React" && ["width", "height"].some(axis => sizingOf(l, axis) === "hug");
  if (doc.elements.some(hugs)) {
    const layers = new Map(doc.elements.map(l => [l.id, l]));
    const children = new Map();
    for (const l of doc.elements) {
      if (!children.has(l.parent)) children.set(l.parent, []);
      children.get(l.parent).push(l);
    }
    // Flow siblings share available space, including at ancestors of the selected layer.
    const pending = new Set();
    for (const layer of requested) {
      for (let l = layer; l && !pending.has(l); l = layers.get(l.parent)) pending.add(l);
    }
    const exported = new Set(exporting ? requested : []);
    for (const l of exported) for (const child of children.get(l.id) ?? []) exported.add(child);
    for (const l of exported) pending.add(l);
    for (const l of pending) {
      if (hugs(l)) throw Error(`"${l.name}" is a React layer that hugs its content, which only the open board can measure. Give it a fixed size with layer resize first.`);
      if (usesFlow(l)) for (const child of children.get(l.id) ?? []) pending.add(child);
    }
  }
}

function measureHeadless(doc, layer, board, origin = "padding", exporting = false) {
  validateMeasurement(doc, [layer], exporting);
  return measureExport(doc, layer, board, origin);
}

function apply(raw, command, input, board, parsed) {
  const { group, args: a } = JSON.parse(command);
  if (group === "fill-image") return JSON.stringify({ data: fillImage(selected(readDocument(raw), a.id), a.effect) });
  if (group === "export-jsx" || group === "styles") {
    const doc = parsed ?? readDocument(raw);
    if (group === "export-jsx") return JSON.stringify({ data: exportCode(doc, selected(doc, a.id), a) });
    const remaining = new Set(a.ids);
    const styles = Object.create(null);
    const layers = new Map(doc.elements.map(layer => [layer.id, layer]));
    const requested = Array.from(remaining, id => {
      const layer = layers.get(id);
      requireValue(layer, "Unknown layer: " + id);
      return layer;
    });
    validateMeasurement(doc, requested, false);
    for (const id of remaining) measureExport(doc, layers.get(id), board, "border", nodes => {
      for (const [key, node] of nodes) {
        if (!remaining.delete(key)) continue;
        const css = getComputedStyle(node);
        const values = Object.fromEntries(Array.from(css, name => [name, css.getPropertyValue(name)]));
        // Chromium enumerates longhands even when an authored shorthand has a computed value.
        const layer = layers.get(key);
        const authored = boardLayerStyle(layer, doc.tokens, usesFlow(layers.get(layer.parent)));
        for (const property of Object.keys(authored)) {
          const name = property.replace(/[A-Z]/g, c => "-" + c.toLowerCase());
          const value = css.getPropertyValue(name);
          if (value) values[name] = value;
        }
        styles[key] = values;
      }
    });
    return JSON.stringify({ data: styles });
  }
  if (group === "effect" && ["opacity","reorder"].includes(a.op)) return effectEdit(readDocument(raw), a);
  if (group !== "layer" && !(group === "export-svg" && board)) return execute(raw, command, input);
  if (["shape","pen","pencil"].includes(a.op)) return draw(readDocument(raw), a);
  const handled = ["measure", "points", "point", "shape-count", "fill-rule", "flip", "rotate", "align", "flow", "padding", "gap", "layout-align", "sizing", "colors", "color-opacity", "radius", "replace-color"];
  if (group !== "export-svg" && !handled.includes(a.op)) return execute(raw, command, input);

  let doc = parsed ?? readDocument(raw);
  const layer = selected(doc, a.id), parent = doc.elements.find(l => l.id === layer.parent);
  const update = fn => { doc = editLayer(doc, layer, fn); };
  const style = patch => update(l => ({ ...l, style: { ...l.style, ...patch } }));
  const measure = () => measureHeadless(doc, layer, board);
  if (group === "export-svg") return JSON.stringify({ data: { markup: exportSvg(doc, layer.id, measureHeadless(doc, layer, board, "border", true)) } });
  switch (a.op) {
    case "measure": {
      const box = measure().get(layer.id);
      return JSON.stringify({ data: parent ? box : { ...box, x: layer.x, y: layer.y } });
    }
    case "points": case "point": {
      requireValue(layer.path, "Choose a Vector layer.");
      const paths = editablePaths(layer.path.d);
      if (a.op === "points") return JSON.stringify({ data: paths });
      doc = editPoint(doc, layer, paths, a);
      break;
    }
    case "shape-count": update(l => setCount(l, a.count)); break;
    case "fill-rule":
      requireValue(layer.path && ["evenodd","nonzero"].includes(a.rule), "Choose a vector and a fill rule.");
      update(l => ({ ...l, path: { ...l.path, fillRule: a.rule } }));
      break;
    case "flip":
      requireValue(layer.path && ["horizontal","vertical"].includes(a.direction), "Choose a vector and flip direction.");
      update(l => flipVector(l, a.direction === "horizontal"));
      break;
    case "rotate": style({ rotate: rotated(layer.style.rotate, a.angle) }); break;
    case "align": {
      requireValue(parent && !usesFlow(parent), "Alignment requires a parent frame in Free layout.");
      const boxes = measure(), own = boxes.get(layer.id), inner = boxes.get(parent.id);
      const axis = ["left","center-x","right"].includes(a.edge) ? "x" : "y";
      const place = {left:"start", top:"start", "center-x":"center", "center-y":"center", right:"end", bottom:"end"}[a.edge];
      requireValue(place, "Unknown alignment.");
      const angle = degrees(layer.style.rotate);
      const offset = axis === "x" ? alignedOffset(place, inner.innerWidth, own.width, own.height, angle)
        : alignedOffset(place, inner.innerHeight, own.height, own.width, angle);
      update(l => ({ ...l, [axis]: offset }));
      break;
    }
    case "flow": {
      requireValue(layer.kind === "Frame" && ["free","grid","vertical","horizontal"].includes(a.mode), "Choose a frame and flow.");
      requireValue(a.columns == null || (a.mode === "grid" && a.columns >= 1 && a.columns <= 64), "Grid supports 1–64 columns.");
      const boxes = a.mode === "free" && usesFlow(layer) ? measure() : null;
      doc = switchFlow(doc, layer.id, a.mode, id => {
        const box = boxes?.get(id);
        return box && { x: box.x, y: box.y, w: box.width, h: box.height };
      });
      if (a.columns != null) style({ gridTemplateColumns: columnsValue(a.columns) });
      break;
    }
    case "padding": {
      requireValue(layer.kind === "Frame" && usesFlow(layer), "Choose an auto-layout frame.");
      const sides = { all: [0,1,2,3], horizontal: [1,3], vertical: [0,2], top: [0], right: [1], bottom: [2], left: [3] };
      requireValue(Object.hasOwn(sides, a.side), "Unknown padding side.");
      style(paddingPatch(layer.style, doc.tokens, sides[a.side], lengthField(a.value, "padding-left", "Spacing", doc.tokens)));
      break;
    }
    case "gap": {
      const flow = flowOf(layer.style), main = flow === "horizontal" ? 1 : 0;
      requireValue(layer.kind === "Frame" && usesFlow(layer), "Choose an auto-layout frame.");
      requireValue(["row","column","main"].includes(a.axis) && !(a.axis === "main" && flow === "grid"), "Choose a visible gap axis.");
      const axis = a.axis === "main" ? main : a.axis === "row" ? 0 : 1;
      const wraps = layer.style.flexWrap && layer.style.flexWrap !== "nowrap";
      requireValue(flow === "grid" || wraps || axis === main, "Enable wrapping to set the cross-axis gap.");
      requireValue(a.value.toLowerCase() !== "auto" || (flow !== "grid" && axis === main), "Auto gap requires the main flex axis.");
      const value = a.value.toLowerCase() === "auto" ? "auto" : lengthField(a.value, "column-gap", "Spacing", doc.tokens);
      style(gapPatch(layer.style, doc.tokens, axis, value));
      break;
    }
    case "layout-align":
      requireValue(layer.kind === "Frame" && usesFlow(layer) && [a.horizontal,a.vertical].every(p => ["start","center","end"].includes(p)), "Choose a flow frame and a pad position.");
      style(padPatch(layer.style, flowOf(layer.style), a.horizontal, a.vertical));
      break;
    case "sizing": {
      const parentFlow = parent && flowOf(parent.style);
      requireValue(["width","height"].includes(a.axis), "Choose width or height.");
      const canHug = sizingOf(layer,a.axis,parentFlow) === "hug" || ["Text","React"].includes(layer.kind) || (layer.kind === "Frame" && usesFlow(layer));
      requireValue(a.mode === "fixed" || (a.mode === "hug" && canHug) || (a.mode === "fill" && parentFlow === "grid" && !layer.path), "Sizing mode unavailable for this layer.");
      const px = a.mode === "fixed" ? measure().get(layer.id)[a.axis] : undefined;
      update(l => withSizing(l, a.axis, a.mode, px));
      break;
    }
    case "radius":
      requireValue(!layer.path, "Corner radius is unavailable on a Vector.");
      update(l => {
        const style = { ...l.style, borderRadius: lengthField(a.value, "border-radius", "Radius", doc.tokens) };
        for (const corner of ["TopLeft","TopRight","BottomLeft","BottomRight"]) delete style["border"+corner+"Radius"];
        return { ...l, style };
      });
      break;
    case "colors": case "color-opacity": case "replace-color": {
      const children = new Map();
      for (const l of doc.elements) {
        if (!children.has(l.parent)) children.set(l.parent, []);
        children.get(l.parent).push(l);
      }
      const { ids, entries } = selectionPaint(children, layer);
      if (a.op === "colors") return JSON.stringify({ data: entries.map(({key,value,uses}) => ({key,value,uses})) });
      const old = a.old ?? a.color;
      const match = entries.find(e => e.key === (old.startsWith("@") ? old : colorKey(old)));
      if (!match) return JSON.stringify({data:{id:layer.id}});
      const next = a.op === "color-opacity" ? alpha(match.value, a.percent, doc.tokens) : a.new;
      const validColor = next.startsWith("@")
        ? doc.tokens.some(t => t.kind === "Color" && "@" + t.id === next)
        : localCssValue(next) && CSS.supports("color", next);
      requireValue(validColor, "Choose a CSS color or an existing Color token.");
      doc = replacePaint(doc, ids, match.raws, next);
      break;
    }
  }
  return result(doc, { id: layer.id });
}

export function run(raw, command, input) {
  return apply(raw, command, input, null);
}

export async function render(raw, command, input, size, location, font) {
  const doc = readDocument(raw);
  const { group, args } = JSON.parse(command);
  if (group === "layer" && args.op === "duplicate") {
    const { elements, copies } = duplicateLayer(doc, args);
    doc.elements = elements;
    await checkCanvasImportSize(doc, location, true);
    return result(doc, { copies });
  }
  const fonts = document.createElement("style");
  fonts.textContent = sansFaces + legacySansFaces + monoFaces;
  document.head.append(fonts);
  const board = document.createElement("div");
  board.style.font = font ?? '13px/1.5 "Carbon Sans Variable", sans-serif';
  requireValue(board.style.font, "Invalid board font shorthand.");
  board.style.fontSynthesis = "none";
  board.style.textRendering = "optimizeLegibility";
  Object.assign(board.style, { width: size[0]+"px", height: size[1]+"px", position: "relative" });
  document.body.append(board);
  if (group === "screenshot" || group === "export") {
    await loadBoardFonts(doc);
    return globalThis.CanvasCapture.prepare(doc, board, group, args);
  }
  // measureExport reads synchronously, so its first layout must already have the app's webfonts.
  const geometry = ["styles", "export-svg"].includes(group) || ["measure", "align", "sizing", "flow", "media"].includes(args.op);
  if (geometry) await loadBoardFonts(doc);
  if (group === "layer" && args.op === "html") {
    const ids = importHtml(doc, args);
    await checkCanvasImportSize(doc, location, true);
    return result(doc, { ids });
  }
  if (group === "layer" && args.op === "media") {
    const bytes = Uint8Array.fromBase64(input);
    const file = new File([bytes], args.path.split(/[\\/]/).pop());
    const { layers, root, dropped } = await importMedia(file, args.page, args.parent);
    const layer = layers.find(l => l.id === root);
    const parent = args.parent && selected(doc, args.parent);
    const box = parent && measureHeadless(doc, parent, board, "border").get(parent.id);
    const width = box?.width ?? board.clientWidth, height = box?.height ?? board.clientHeight;
    fitMedia(layer, box?.innerWidth ?? width, box?.innerHeight ?? height);
    layer.x = args.x ?? (width - parseFloat(layer.style.width)) / 2;
    layer.y = args.y ?? (height - parseFloat(layer.style.height)) / 2;
    doc.elements.push(...layers);
    await checkCanvasImportSize(doc, location, true);
    return result(doc, { id: root, layers: layers.map(l => l.id), dropped });
  }
  return apply(raw, command, input, board, doc);
}

async function loadBoardFonts(doc) {
  const text = new Set(" M");
  for (const layer of doc.elements) {
    if (layer.kind === "Text") for (const char of layer.text) text.add(char);
  }
  const sample = Array.from(text).join("");
  await Promise.all(["Carbon Sans Variable", "Geist Variable", "Geist Mono Variable"].map(family => document.fonts.load('16px "' + family + '"', sample)));
}
