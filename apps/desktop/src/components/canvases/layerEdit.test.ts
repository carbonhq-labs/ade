import { expect, it } from "vitest";
import { newLayer, type Document } from "./document";
import { editLayer, editedSlot } from "./layerEdit";

const a = newLayer("Rectangle", "p", null, 0, 0);
const b = newLayer("Rectangle", "p", null, 200, 0);
const doc: Document = { version: 1, elements: [a, b], tokens: [], pages: [] };

it("uses the same slot in both directions and ignores unrelated versions", () => {
  const first = editLayer(doc, b, (l) => ({ ...l, x: 300 }));
  const second = editLayer(first, b, (l) => ({ ...l, y: 400 }));
  expect(second.elements[1]).toMatchObject({ x: 300, y: 400 });
  expect(editedSlot(doc.elements, first.elements)).toBe(1);
  expect(editedSlot(first.elements, doc.elements)).toBe(1);
  expect(editedSlot(doc.elements, second.elements)).toBeUndefined();
  expect(editLayer(doc, { ...a, id: "deleted" }, (l) => l)).toBe(doc);
});
