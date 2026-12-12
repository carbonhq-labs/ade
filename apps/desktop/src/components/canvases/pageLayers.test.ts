import { expect, it } from "vitest";
import { newLayer } from "./document";
import { pageLayers } from "./pageLayers";

const frame = newLayer("Frame", "p", null, 0, 0);
const child = newLayer("Rectangle", "p", frame.id, 10, 10);
const other = newLayer("Rectangle", "q", null, 0, 0);
const elements = [frame, child, other];

it("indexes one page's layers by id and by parent", () => {
  const tree = pageLayers(elements, "p");
  expect(tree.byId.get(child.id)).toBe(child);
  expect(tree.byId.get(other.id)).toBeUndefined();
  expect(tree.children.get(frame.id)).toEqual([child]);
});
