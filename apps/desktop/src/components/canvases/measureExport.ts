import { segments, spanStyle } from "./textRuns.js";
import { boardLayerStyle, usesFlow, type Document, type Layer } from "./document";
import type { ExportBox } from "./svgExport.js";

export function canvasBoardMetrics(board: Element | null | undefined) {
  const css = board && getComputedStyle(board);
  return {
    viewportSize: [window.innerWidth, window.innerHeight],
    boardSize: board && [board.clientWidth, board.clientHeight],
    boardFont: css && [css.fontStyle, css.fontWeight, css.fontSize + "/" + css.lineHeight, css.fontFamily].join(" "),
  };
}

// Measure the saved hierarchy at 1:1. The visible board may be zoomed, culled or showing an agent preview.
export function measureExport(doc: Document, selected: Layer | Layer[], board: HTMLElement, origin: "border" | "padding" = "border", inspect?: (nodes: Map<string, HTMLElement>) => void, intrinsicStyle?: (layer: Layer) => Partial<CSSStyleDeclaration> | undefined) {
  const layers = new Map(doc.elements.map((layer) => [layer.id, layer]));
  const children = new Map<string, Layer[]>();
  for (const layer of doc.elements) {
    if (!layer.parent) continue;
    const siblings = children.get(layer.parent);
    if (siblings) siblings.push(layer);
    else children.set(layer.parent, [layer]);
  }
  const roots = new Set<Layer>();
  for (let root of Array.isArray(selected) ? selected : [selected]) {
    while (root.parent) root = layers.get(root.parent)!;
    roots.add(root);
  }

  const host = document.createElement("div");
  Object.assign(host.style, {
    position: "absolute",
    inset: "0",
    visibility: "hidden",
    pointerEvents: "none",
    width: board.clientWidth + "px",
    height: board.clientHeight + "px",
    contain: "strict",
  });
  host.inert = true;
  const nodes = new Map<string, HTMLElement>();
  function append(layer: Layer, parent: HTMLElement, inFlow: boolean) {
    const node = document.createElement("div");
    const style = boardLayerStyle(layer, doc.tokens, inFlow);
    node.style.borderRadius = "var(--ce-layer-radius, 0px)";
    node.style.setProperty("--ce-layer-radius", String(Reflect.get(style, "--ce-layer-radius") ?? "0px"));
    Object.assign(node.style, style, intrinsicStyle?.(layer), {
      left: inFlow ? "" : layer.x + "px",
      top: inFlow ? "" : layer.y + "px",
      rotate: "none",
    });
    if (layer.kind === "Text") {
      for (const part of segments(layer)) {
        if (!part.style) node.append(part.text);
        else {
          const span = document.createElement("span");
          Object.assign(span.style, spanStyle(part.style));
          span.textContent = part.text;
          node.append(span);
        }
      }
    }
    parent.append(node);
    nodes.set(layer.id, node);
    for (const child of children.get(layer.id) ?? []) append(child, node, usesFlow(layer));
  }
  for (const root of roots) append(root, host, false);
  board.append(host);
  try {
    const boxes = new Map<string, ExportBox & { innerWidth: number; innerHeight: number }>();
    const rects = new Map(Array.from(nodes, ([id, el]) => [id, el.getBoundingClientRect()]));
    for (const [id, rect] of rects) {
      const layer = layers.get(id)!;
      const parent = layer.parent && rects.get(layer.parent);
      const paddingOrigin = origin === "padding" && layer.parent ? nodes.get(layer.parent) : null;
      const node = nodes.get(id)!;
      boxes.set(id, {
        innerWidth: node.clientWidth,
        innerHeight: node.clientHeight,
        x: parent ? rect.x - parent.x - (paddingOrigin?.clientLeft ?? 0) : 0,
        y: parent ? rect.y - parent.y - (paddingOrigin?.clientTop ?? 0) : 0,
        width: rect.width,
        height: rect.height,
      });
    }
    if (inspect) {
      host.style.visibility = "visible";
      host.style.pointerEvents = "auto";
      for (const [id, node] of nodes) {
        node.style.rotate = String(boardLayerStyle(layers.get(id)!, doc.tokens, false).rotate ?? "");
      }
      inspect(nodes);
    }
    return boxes;
  } finally {
    host.remove();
  }
}
