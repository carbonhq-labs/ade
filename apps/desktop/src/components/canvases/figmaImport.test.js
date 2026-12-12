import { expect, it } from "vitest";
import { importFigma } from "./figmaImport.js";

it("keeps editable text inside its imported auto-layout frame", () => {
  const box = { x: 100, y: 200, width: 90, height: 32 };
  const node = {
    type: "FRAME",
    name: "Button",
    layoutMode: "HORIZONTAL",
    absoluteBoundingBox: box,
    children: [
      {
        type: "TEXT",
        name: "Label",
        characters: "Continue",
        absoluteBoundingBox: { ...box, x: 108, y: 204 },
        fills: [
          {
            type: "SOLID",
            color: { r: 1, g: 0, b: 0 },
            boundVariables: { color: { id: "accent" } },
          },
        ],
      },
    ],
  };
  const { layers, tokens } = importFigma(
    { node, variables: { accent: { name: "Accent" } } },
    { page: "p" },
  );
  expect(layers[0]).toMatchObject({
    kind: "Frame",
    x: 0,
    y: 0,
    style: { display: "flex", flexDirection: "row" },
  });
  expect(layers[1]).toMatchObject({
    kind: "Text",
    parent: layers[0].id,
    text: "Continue",
    x: 8,
    y: 4,
  });
  expect(layers[1].effects[0].fields.color).toBe("@" + tokens[0].id);
  expect(tokens[0]).toMatchObject({ kind: "Color", name: "Accent", value: "#ff0000ff" });
});

it("writes vector geometry that the saved canvas can reopen", async () => {
  const { execute } = await import("./documentCommands.js");
  const { readDocument } = await import("./model.js");
  const node = {
    type: "VECTOR",
    name: "Triangle",
    absoluteBoundingBox: { x: 20, y: 30, width: 8, height: 8 },
    fillGeometry: [{ path: "M0 0h8v8z", windingRule: "EVENODD" }],
  };
  const command = JSON.stringify({ group: "import-figma", args: { page: "page-1" } });
  const result = JSON.parse(
    execute('{"version":1,"elements":[]}', command, JSON.stringify({ node })),
  );
  const [layer] = readDocument(result.content).elements;
  expect(layer).toMatchObject({
    id: result.data.root,
    kind: "Vector",
    path: { width: 8, height: 8, fillRule: "evenodd" },
  });
});

it("keeps embedded image fills, blur and shadows when a variable cannot be read", () => {
  const image = "data:image/png;base64,aGVsbG8=";
  const node = {
    type: "RECTANGLE",
    name: "Cover",
    absoluteBoundingBox: { x: 0, y: 0, width: 40, height: 60 },
    fills: [{ type: "IMAGE", imageRef: "cover", scaleMode: "FIT" }],
    cornerRadius: 8,
    boundVariables: { topLeftRadius: { id: "unavailable" } },
    effects: [
      { type: "LAYER_BLUR", radius: 2 },
      {
        type: "DROP_SHADOW",
        offset: { x: 1, y: 2 },
        color: { r: 0, g: 0, b: 0, a: 0.5 },
        radius: 4,
      },
    ],
  };
  const result = importFigma({ node, images: { cover: image } }, { page: "page-1" });
  expect(result.layers[0].effects).toMatchObject([
    { kind: "Fill", fields: { type: "Image", image, fit: "contain" } },
    { kind: "Filter", fields: { type: "blur", amount: "2px" } },
    { kind: "Shadow", fields: { color: "#00000080", blur: "4px" } },
  ]);
  expect(result.layers[0].style.borderRadius).toBe("8px");
  expect(result.warnings).toContain("Unavailable variables use their resolved values");
});

it("keeps a stroke-only icon as one painted vector outline", () => {
  const node = {
    name: "Slash",
    type: "VECTOR",
    absoluteBoundingBox: { x: 0, y: 0, width: 12, height: 12 },
    fillGeometry: [],
    strokeGeometry: [{ path: "M0 0L12 10L10 12Z", windingRule: "NONZERO" }],
    strokes: [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }],
    strokeWeight: 2,
  };
  const [layer] = importFigma({ node }, { page: "p" }).layers;
  expect(layer.kind).toBe("Vector");
  expect(layer.path.d).toContain("12");
  expect(layer.effects.map((e) => e.kind)).toEqual(["Fill"]);
  expect(layer.effects[0].fields.color).toBe("#ff0000ff");
});

it("keeps hug sizing and resolves typography alias arrays", () => {
  const box = { x: 0, y: 0, width: 40, height: 20 };
  const label = {
    type: "TEXT",
    name: "Label",
    characters: "Hi",
    absoluteBoundingBox: box,
    layoutSizingHorizontal: "HUG",
    style: { fontSize: 14, letterSpacing: 1 },
    boundVariables: { fontSize: [{ id: "size" }], letterSpacing: [{ id: "space" }] },
  };
  const node = {
    name: "Button",
    type: "FRAME",
    layoutMode: "HORIZONTAL",
    primaryAxisSizingMode: "AUTO",
    absoluteBoundingBox: box,
    children: [label],
  };
  const { layers, tokens } = importFigma(
    { node, variables: { size: { name: "Size" }, space: { name: "Tracking" } } },
    { page: "p" },
  );
  expect(layers.map((l) => l.style.width)).toEqual(["fit-content", "fit-content"]);
  expect(layers[1].style.fontSize).toBe("@" + tokens[0].id);
  expect(layers[1].style.letterSpacing).toBe("@" + tokens[1].id);
  node.children.push({
    ...label,
    name: "Badge",
    absoluteBoundingBox: { ...box, x: 29, y: 3 },
    layoutPositioning: "ABSOLUTE",
  });
  const mixed = importFigma({ node }, { page: "p" });
  expect(mixed.layers[0].style).toMatchObject({ display: "block", width: "40px" });
  expect(mixed.layers[2]).toMatchObject({ x: 29, y: 3 });
  expect(mixed.warnings).toContain(
    "Frames with absolutely positioned children use fixed positions",
  );
});
