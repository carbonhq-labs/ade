import { newLayer, type Layer } from "./document";
import { normalizePath, rebasePath, type Point } from "./vectorPath.js";

export const shapeTools = ["Line", "Arrow", "Ellipse", "Polygon", "Star"] as const;
export type ShapeTool = typeof shapeTools[number];
export type CountedShape = { kind: "Polygon" | "Star"; count: number };

export function isShapeTool(name: string): name is ShapeTool {
  return shapeTools.some(tool => tool === name);
}

function radialPath(shape: CountedShape, width: number, height: number) {
  const star = shape.kind === "Star";
  const n = shape.count * (star ? 2 : 1);
  const vertices = Array.from({ length: n }, (_, i) => {
    const angle = i * 2 * Math.PI / n - Math.PI / 2;
    const radius = star && i % 2 ? 0.45 : 1;
    return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  });
  const xs = vertices.map(p => p.x);
  const ys = vertices.map(p => p.y);
  const left = Math.min(...xs), top = Math.min(...ys);
  const sx = width / (Math.max(...xs) - left), sy = height / (Math.max(...ys) - top);
  const commands = vertices.map((p, i) => `${i ? "L" : "M"}${(p.x - left) * sx} ${(p.y - top) * sy}`);
  return normalizePath(commands.join(" ") + " Z");
}

export function changeShapeCount(layer: Layer, count: number): Layer {
  if (!layer.shape || !layer.path) return layer;
  const shape = { ...layer.shape, count };
  return { ...layer, shape, path: { ...layer.path, d: radialPath(shape, layer.path.width, layer.path.height) } };
}

export function shapeGeometry(tool: ShapeTool, dx: number, dy: number) {
  if (tool === "Line" || tool === "Arrow") {
    let d = `M0 0 L${dx} ${dy}`;
    if (tool === "Arrow") {
      const length = Math.hypot(dx, dy) || 1;
      const scale = Math.min(12, length * 0.35) / length;
      const x = dx * scale, y = dy * scale;
      d += ` M${dx - x - y / 2} ${dy - y + x / 2} L${dx} ${dy} L${dx - x + y / 2} ${dy - y - x / 2}`;
    }
    return { ...rebasePath(normalizePath(d)), shape: undefined };
  }
  const width = Math.max(1, Math.abs(dx)), height = Math.max(1, Math.abs(dy));
  const x = Math.min(0, dx), y = Math.min(0, dy);
  if (tool === "Ellipse") {
    const rx = width / 2, ry = height / 2;
    return { x, y, width, height, shape: undefined,
      d: normalizePath(`M0 ${ry} A${rx} ${ry} 0 0 1 ${width} ${ry} A${rx} ${ry} 0 0 1 0 ${ry} Z`) };
  }
  const shape = { kind: tool, count: tool === "Polygon" ? 3 : 5 };
  return { x, y, width, height, shape, d: radialPath(shape, width, height) };
}

export function newShape(tool: ShapeTool, page: string, parent: string | null, start: Point, delta?: Point) {
  const open = tool === "Line" || tool === "Arrow";
  const g = shapeGeometry(tool, delta?.x ?? 100, delta?.y ?? (open ? 0 : 100));
  const layer = newLayer("Vector", page, parent, Math.round(start.x) + g.x, Math.round(start.y) + g.y);
  layer.name = tool;
  layer.path = { d: g.d, width: g.width, height: g.height, fillRule: "nonzero" };
  layer.shape = g.shape;
  layer.style.width = g.width + "px";
  layer.style.height = g.height + "px";
  layer.effects[0].enabled = !open;
  layer.effects[1].enabled = open;
  return layer;
}
