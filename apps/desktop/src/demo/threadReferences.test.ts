import { expect, it } from "vitest";
import { FILE_PATH_CLASS, type HastNode } from "@/lib/markdownPlugins";
import { linkReferences, shorthand } from "@/components/workspace/threadReferences";

const text = (value: string): HastNode => ({ type: "text", value });

it("keeps punctuation and emphasis around separate inline references", () => {
  const node: HastNode = { type: "element", tagName: "strong", children: [
    text("Compare ade#59, carbonhq-labs/ade#56 and #52 (4334b9e)."),
  ] };
  linkReferences(node);
  expect(node.children?.map(child => child.value ?? child.properties?.href)).toEqual([
    "Compare ", shorthand + "ade#59", ", ", shorthand + "carbonhq-labs/ade#56", " and ",
    shorthand + "#52", " (", shorthand + "4334b9e", ").",
  ]);
});

it("skips code, existing links and file path spans", () => {
  const nodes: HastNode[] = ["pre", "code", "a", "kbd", "span"].map(tagName => ({
    type: "element", tagName, properties: tagName === "span" ? { className: [FILE_PATH_CLASS] } : {},
    children: [text("ade#59 74517a9")],
  }));
  const original = structuredClone(nodes);
  linkReferences({ type: "root", children: nodes });
  expect(nodes).toEqual(original);
});
