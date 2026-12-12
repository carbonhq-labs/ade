import { expect, it } from "vitest";
import { vectorShadowFilter } from "./document";
import { exportCode, fillImage } from "./codeExport";
import { newLayer } from "./model.js";

it("exports a React layer as a wrapper with the verbatim module and CSS in separate files", () => {
  const layer = newLayer("React", "page", null, 0, 0);
  layer.code = "export default function App() { return <b>Hello</b>; }";
  layer.css = "b { color: red }";
  layer.style.height = "fit-content";
  const { jsx, files } = exportCode({ elements: [layer], tokens: [] }, layer, {});
  expect(jsx).toContain(`<div id={"${layer.id}"}`);
  expect(jsx).toContain('<CanvasLayer0 /></div>');
  expect(jsx).toContain('"height":"fit-content"');
  expect(files).toEqual({ "CanvasLayer0.tsx": layer.code, "CanvasLayer0.css": layer.css });
});

it("extracts the selected image even when that fill is disabled", () => {
  const fill = (id, enabled, bytes) => ({ id, enabled, kind: "Fill", fields: {
    type: "Image", image: "data:image/png;base64," + bytes,
  } });
  const layer = { effects: [fill("a", false, "AQ=="), fill("b", true, "Ag==")] };
  expect(fillImage(layer).base64).toBe("Ag==");
  expect(fillImage(layer, "a").base64).toBe("AQ==");
  expect(() => fillImage(layer, "missing")).toThrow();
});

it("retains every enabled SVG shadow and its linked lengths", () => {
  const shadow = enabled => ({ kind: "Shadow", enabled, fields: { x: "@gap", y: "4px", blur: "6px", color: "black" } });
  const layer = { effects: [shadow(true), shadow(false), shadow(true)] };
  const tokens = [{ id: "gap", value: "var(--gap)" }];
  expect(vectorShadowFilter(layer, tokens)).toBe("drop-shadow(var(--gap) 4px 6px black) drop-shadow(var(--gap) 4px 6px black)");
});
