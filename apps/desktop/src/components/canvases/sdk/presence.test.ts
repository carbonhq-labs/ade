import { expect, it } from "vitest";
import { newLayer, type Document, type Layer } from "../document";
import { arrivalPlan, draftChanges } from "./presence";

const layer = (id: string, parent: string | null = null, kind: Layer["kind"] = "Rectangle") => ({
  ...newLayer(kind, "page", parent, 0, 0),
  id,
});
const document = (elements: Layer[]): Document => ({ version: 1, pages: [], tokens: [], elements });

it("reveals each nested frame with its last new descendant", () => {
  const doc = document([layer("outer", null, "Frame"), layer("inner", "outer", "Frame"), layer("a", "inner"), layer("b", "inner"), layer("c", "outer")]);
  const { added, changed } = draftChanges(document([]), doc);
  expect(arrivalPlan(doc, added, changed).map(({ id, reveal }) => [id, reveal])).toEqual([
    ["outer", []],
    ["inner", []],
    ["a", ["a"]],
    ["b", ["b", "inner"]],
    ["c", ["c", "outer"]],
  ]);
});

it("visits changed layers in paint order and only makes new layers skeletons", () => {
  const before = document([layer("still"), layer("moved"), layer("removed")]);
  const after = document([...structuredClone(before.elements.slice(0, 1)), layer("new"), { ...before.elements[1], x: 10 }]);
  const { added, changed } = draftChanges(before, after);
  expect(added).toEqual(["new"]);
  expect(changed).toEqual(["moved"]);
  expect(arrivalPlan(after, added, changed).map(({ id, reveal }) => [id, reveal])).toEqual([
    ["new", ["new"]],
    ["moved", []],
  ]);
});

it("reveals a frame once when its child comes first in the file", () => {
  const doc = document([layer("child", "frame"), layer("frame", null, "Frame")]);
  expect(arrivalPlan(doc, ["child", "frame"], []).map((v) => v.reveal)).toEqual([["child", "frame"], []]);
});

it("visits 60 layers individually and groups descendants above 60", () => {
  const outer = layer("outer", null, "Frame");
  const inner = layer("inner", outer.id, "Frame");
  const children = Array.from({ length: 58 }, (_, i) => layer(String(i), inner.id));
  const elements = [outer, inner, ...children];
  const added = elements.map((l) => l.id);
  expect(arrivalPlan(document(elements), added, []).map((v) => v.id)).toEqual(added);
  const crowded = document([...elements, layer("moved")]);
  expect(arrivalPlan(crowded, added, ["moved"]).map(({ id, reveal }) => [id, reveal])).toEqual([
    ["outer", added],
    ["moved", []],
  ]);
});

it.each([[1, 420], [10, 160], [60, 40]])("uses a bounded dwell for a batch of %i visits", (count, dwell) => {
  const doc = document(Array.from({ length: count }, (_, i) => layer(String(i))));
  const plan = arrivalPlan(doc, doc.elements.map((l) => l.id), []);
  expect(plan.map((v) => v.dwell)).toEqual(Array(count).fill(dwell));
});

it("defers a pending frame reveal when the next draft adds a sibling", () => {
  const parent = layer("frame", null, "Frame");
  const a = layer("a", parent.id);
  const b = layer("b", parent.id);
  const first = arrivalPlan(document([parent, a]), [parent.id, a.id], []);
  const next = arrivalPlan(document([parent, a, b]), [b.id], [], first.slice(1));
  expect(next.map(({ id, reveal }) => [id, reveal])).toEqual([["a", ["a"]], ["b", ["b", "frame"]]]);
  const removed = arrivalPlan(document([parent]), [], [], next);
  expect(removed.map((v) => v.reveal)).toEqual([["frame"]]);
});

it("finishes on the most recent edit when an earlier target changes again", () => {
  const doc = document([layer("a"), layer("b")]);
  const pending = arrivalPlan(doc, [], ["a", "b"]);
  expect(arrivalPlan(doc, [], ["a"], pending).map((v) => v.id)).toEqual(["b", "a"]);
});
