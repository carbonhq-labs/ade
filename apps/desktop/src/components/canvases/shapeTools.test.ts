import { expect, it } from "vitest";
import { readDocument } from "./document";
import { editLayer } from "./layerEdit";
import { changeShapeCount, newShape } from "./shapeTools";
import { editedLayer } from "./vectorEdit";
import { parsePath } from "./vectorPath.js";

const start = { x: 90, y: 60 };
const page = { id: "page-1", name: "Page", background: "#282828" };

it.each(["Line", "Arrow"] as const)("preserves the endpoints of a %s dragged to the upper left", tool => {
  const layer = newShape(tool, page.id, null, start, { x: -80, y: -40 });
  const [shaft] = parsePath(layer.path!.d);
  expect(shaft.points.map(p => [p.x + layer.x, p.y + layer.y])).toEqual([[90, 60], [10, 20]]);
  expect(layer.effects.map(e => e.enabled)).toEqual([false, true]);
});

it.each([["Polygon", 3, 1], ["Star", 5, 2]] as const)("keeps %s counts editable after resizing and saving", (tool, count, multiplier) => {
  const layer = newShape(tool, page.id, null, start);
  expect(layer.shape?.count).toBe(count);
  const doc = editLayer({ version: 1, pages: [page], tokens: [], elements: [layer] }, layer,
    l => ({ ...l, style: { ...l.style, width: "230px" } }));
  const updated = changeShapeCount(doc.elements[0], 7);
  const saved = readDocument(JSON.stringify({ ...doc, elements: [updated] })).elements[0];
  expect(saved.shape?.count).toBe(7);
  expect(saved.path?.width).toBe(230);
  const paths = parsePath(saved.path!.d);
  expect(paths[0].points).toHaveLength(7 * multiplier);
  paths[0].points[0].y += 3;
  expect(editedLayer(saved, paths).shape).toBeUndefined();
});
