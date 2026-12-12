import { expect, it } from "vitest";
import { newLayer, type Document, type Layer } from "../document";
import { boxOf, drawnLayer, duplicate, originOf, place, remove, reparent, rowsOf, shownRows, topmost, withBoxes, withPositions } from "./doc";

const named = (layer: Layer, name: string) => ({ ...layer, name });
const frame = named(newLayer("Frame", "p", null, 100, 50), "frame");
const inner = named(newLayer("Frame", "p", frame.id, 20, 10), "inner");
const leaf = named(newLayer("Rectangle", "p", inner.id, 5, 5), "leaf");
const loose = named(newLayer("Rectangle", "p", null, 400, 300), "loose");
const text = named(newLayer("Text", "p", null, 0, 0), "text");
const other = named(newLayer("Rectangle", "q", null, 0, 0), "other page");
const doc: Document = { version: 1, pages: [], tokens: [], elements: [frame, inner, leaf, loose, text, other] };
const names = (d: Document) => d.elements.map((l) => l.name).join(",");
const find = (d: Document, name: string) => d.elements.find((l) => l.name === name)!;

it("lists a page's rows depth-first in paint order", () => {
  expect(rowsOf(doc, "p")).toEqual([
    { key: frame.id, depth: 0 },
    { key: inner.id, depth: 1 },
    { key: leaf.id, depth: 2 },
    { key: loose.id, depth: 0 },
    { key: text.id, depth: 0 },
  ]);
});

it("hides what sits under a closed layer, and keeps a carried block showing inside one", () => {
  const rows = rowsOf(doc, "p");
  const flags = (open: string[], moving?: string[]) =>
    shownRows(rows, new Set(open), moving).map((r) => `${doc.elements.find((l) => l.id === r.key)!.name}${r.parent ? (r.open ? "-" : "+") : ""}`);
  expect(flags([])).toEqual(["frame+", "loose", "text"]);
  expect(flags([frame.id])).toEqual(["frame-", "inner+", "loose", "text"]);
  expect(flags([frame.id, inner.id])).toEqual(["frame-", "inner-", "leaf", "loose", "text"]);
  // An open layer under a closed one still hides.
  expect(flags([inner.id])).toEqual(["frame+", "loose", "text"]);
  // A drag carrying `inner` shows it, by its own fold, though `frame` is closed; what follows hides again.
  const carried = [...rows.slice(0, 1), ...rows.slice(1, 3), { key: text.id, depth: 1 }, rows[3]];
  expect(shownRows(carried, new Set(), [inner.id, leaf.id]).map((r) => r.key)).toEqual([frame.id, inner.id, loose.id]);
});

it("adds up ancestors for a layer's origin and drops keys an ancestor already carries", () => {
  expect(originOf(doc, leaf.id)).toEqual({ x: 120, y: 60 });
  expect(topmost(doc, [leaf.id, frame.id, loose.id])).toEqual([frame.id, loose.id]);
});

it("keeps a layer where it was on the page when it changes parent", () => {
  const out = reparent(doc, leaf.id, null, 0);
  expect(find(out, "leaf")).toMatchObject({ parent: null, x: 125, y: 65 });
  expect(names(out)).toBe("leaf,frame,inner,loose,text,other page");

  const into = reparent(doc, loose.id, inner.id, 1);
  expect(find(into, "loose")).toMatchObject({ parent: inner.id, x: 280, y: 240 });
  expect(names(into)).toBe("frame,inner,leaf,loose,text,other page");
});

it("moves a frame with everything inside it", () => {
  const out = reparent(doc, frame.id, null, 3);
  expect(names(out)).toBe("loose,text,frame,inner,leaf,other page");
  expect(find(out, "leaf").parent).toBe(inner.id);
});

it("removes a layer with its descendants and nothing else", () => {
  expect(names(remove(doc, [inner.id]))).toBe("frame,loose,text,other page");
});

it("duplicates a subtree under fresh ids, right after the original", () => {
  const { doc: out, copies } = duplicate(doc, [frame.id]);
  expect(names(out)).toBe("frame,inner,leaf,frame copy,inner,leaf,loose,text,other page");
  const copy = out.elements.find((l) => l.id === copies[0])!;
  expect(copy).toMatchObject({ x: 116, y: 66, parent: null });
  const copiedInner = out.elements.find((l) => l.parent === copy.id)!;
  expect(copiedInner.id).not.toBe(inner.id);
  expect(new Set(out.elements.map((l) => l.id)).size).toBe(out.elements.length);
});

it("writes only the boxes and positions that changed, and leaves content-sized text alone", () => {
  expect(withPositions(doc, { [loose.id]: { x: 400, y: 300 } }).elements[3]).toBe(loose);
  expect(find(withPositions(doc, { [loose.id]: { x: 10.4, y: 300 } }), "loose").x).toBe(10);

  expect(text.style.height).toBe("fit-content");
  expect(boxOf(text, { width: 80, height: 22 })).toEqual({ x: 0, y: 0, width: 120, height: 22 });
  expect(withBoxes(doc, {}).elements[4]).toBe(text);
  const sized = find(withBoxes(doc, { [loose.id]: { x: 400, y: 300, width: 64.6, height: 10 } }), "loose");
  expect(sized.style).toMatchObject({ width: "65px", height: "10px" });
});

it("places a new layer inside the frame under the point, in that frame's coordinates", () => {
  const within = place(doc, "p", "Rectangle", { x: 130, y: 70 });
  expect(within).toMatchObject({ parent: frame.id, x: 30, y: 20 });
  expect(place(doc, "p", "Rectangle", { x: 900, y: 900 })).toMatchObject({ parent: null, x: 900, y: 900 });
});

it("draws a dragged box from whichever corner the drag ended at, and a shape as a sized vector", () => {
  expect(drawnLayer(doc, "p", "Rectangle", { x: 900, y: 900 }, { x: -90, y: -60 })).toMatchObject({
    parent: null, x: 810, y: 840, style: expect.objectContaining({ width: "90px", height: "60px" }),
  });
  const ellipse = drawnLayer(doc, "p", "Ellipse", { x: 130, y: 70 }, { x: 40, y: 20 });
  expect(ellipse).toMatchObject({ kind: "Vector", parent: frame.id, x: 30, y: 20, name: "Ellipse 1" });
  expect(ellipse.path).toMatchObject({ width: 40, height: 20 });
});
