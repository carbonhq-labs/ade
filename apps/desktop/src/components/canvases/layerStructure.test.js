import { expect, it } from "vitest";
import { execute } from "./documentCommands.js";
import { newLayer } from "./model.js";

it("reads nested layers without emitting document edits", () => {
  const frame = newLayer("Frame", "page-1", null, 0, 0);
  const child = newLayer("Text", "page-1", frame.id, 0, 0);
  const sibling = newLayer("Rectangle", "page-1", null, 0, 0);
  child.name = "Price ($)";
  child.text = "🌱".repeat(100);
  const raw = JSON.stringify({ version: 1, elements: [frame, child, sibling] });
  function query(args) {
    const result = JSON.parse(execute(raw, JSON.stringify({ group: "layer", args }), ""));
    expect(result).not.toHaveProperty("content");
    return result.data;
  }
  expect(query({ op: "tree", id: frame.id, depth: 0 })).toMatchObject([{ id: frame.id, childCount: 1 }]);
  expect(query({ op: "list", parent: frame.id })).toMatchObject([{ id: child.id, text: "🌱".repeat(80) }]);
  expect(query({ op: "find", page: "page-1", within: frame.id, name: "Pr?ce (*)", kind: "Text", text: "🌱" }))
    .toMatchObject([{ id: child.id, page: "page-1", parentPath: [{ id: frame.id, name: frame.name }] }]);
  expect(query({ op: "info", id: frame.id })).toMatchObject({ ...frame, children: [child.id] });
  expect(() => query({ op: "tree", id: "missing" })).toThrow("Unknown layer");
});
