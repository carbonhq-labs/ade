import { describe, it, expect } from "vitest";
import { importSvg } from "./svgImport.js";
import { exportSvg } from "./svgExport.js";
import { newEffect, newLayer, readDocument } from "./model.js";
import icon from "./fixtures/svg/icon.svg?raw";
import scaled from "./fixtures/svg/icon-48.svg?raw";
import ai from "./fixtures/svg/illustrator.svg?raw";
import figma from "./fixtures/svg/figma.svg?raw";
import shapes from "./fixtures/svg/shapes.svg?raw";
import hostile from "./fixtures/svg/hostile.svg?raw";

const read = (s: string) => importSvg(s, { page: "page-1" });
describe("SVG transfer", () => {
  it.each([
    [icon, 1],
    [scaled, 1],
    [ai, 2],
    [figma, 1],
    [shapes, 7],
    [hostile, 2],
  ] as const)("round trips fixture %#", (markup, count) => {
    const { root, layers } = read(markup);
    expect(layers).toHaveLength(count + 1);
    const doc = readDocument(JSON.stringify({ version: 1, elements: layers }));
    const again = read(exportSvg(doc, root));
    const geometry = (ls: typeof layers) =>
      ls
        .slice(1)
        .map((l) => [
          l.x,
          l.y,
          l.path,
          l.style.opacity,
          l.effects.map((e) => [e.fields, e.stops?.map(({ at, color }) => ({ at, color }))]),
        ]);
    expect(geometry(again.layers)).toEqual(geometry(layers));
  });
  it("reflows saved grid cells across rows, with token spacing and independent cell alignment", () => {
    const frame = newLayer("Frame", "page-1", null, 200, 200);
    Object.assign(frame.style, {
      display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
      width: "332px", padding: "6px 10px", gap: "@gutter", justifyItems: "center", alignItems: "end",
    });
    const cards = [16, 20, 10, 12].map(height => {
      const card = newLayer("Rectangle", frame.page, frame.id, 500, 500);
      Object.assign(card.style, { width: "40px", height: height + "px" });
      return card;
    });
    const doc = readDocument(JSON.stringify({
      version: 1, elements: [frame, ...cards],
      tokens: [{ id: "gutter", name: "Gutter", kind: "Spacing", value: "12px" }],
    }));
    function placements() {
      return [...exportSvg(doc, frame.id).matchAll(/translate\(([^)]+)\)/g)].map(match => match[1]);
    }
    expect(placements()).toEqual(["38 10", "146 6", "254 16", "38 38"]);
    doc.elements[0].style.gridTemplateColumns = "repeat(2, minmax(0, 1fr))";
    expect(placements()).toEqual(["65 10", "227 6", "65 40", "227 38"]);
  });

  it("exports a hugging grid and a nested percentage-sized layer in its cell context", () => {
    const frame = newLayer("Frame", "page-1", null, 20, 40);
    Object.assign(frame.style, {
      display: "grid", width: "240px", height: "fit-content",
      gridTemplateColumns: "repeat(2, minmax(0, 1fr))", padding: "10px", gap: "20px",
    });
    const cards = [24, 40, 32].map(height => {
      const card = newLayer("Rectangle", frame.page, frame.id, 800, 900);
      Object.assign(card.style, { width: "100%", height: height + "px" });
      return card;
    });
    const doc = readDocument(JSON.stringify({ version: 1, elements: [frame, ...cards] }));
    expect(exportSvg(doc, frame.id)).toContain('viewBox="0 0 240 112"');
    expect(exportSvg(doc, cards[2].id)).toContain('viewBox="0 0 100 32"');
  });

  it("exports flex children using flow and preserves free coordinates inside nested frames", () => {
    const row = newLayer("Frame", "page-1", null, 0, 0);
    Object.assign(row.style, { display: "flex", flexDirection: "row-reverse", width: "100px", gap: "6px" });
    const a = newLayer("Frame", row.page, row.id, 300, 300);
    a.style.width = "20px";
    const b = newLayer("Rectangle", row.page, row.id, 400, 400);
    b.style.width = "30px";
    const child = newLayer("Rectangle", row.page, a.id, 2, 7);
    const doc = readDocument(JSON.stringify({ version: 1, elements: [row, a, b, child] }));
    const svg = exportSvg(doc, row.id);
    expect([...svg.matchAll(/translate\(([^)]+)\)/g)].map(match => match[1])).toEqual(["80 0", "2 7", "44 0"]);
  });

  it("sizes a grid row from its contents before resolving a percentage height", () => {
    const grid = newLayer("Frame", "page-1", null, 0, 0);
    Object.assign(grid.style, { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))" });
    const cards = ["100%", "20px", "12px"].map(height => {
      const card = newLayer("Rectangle", grid.page, grid.id, 0, 0);
      card.style.height = height;
      return card;
    });
    const doc = readDocument(JSON.stringify({ version: 1, elements: [grid, ...cards] }));
    expect(exportSvg(doc, cards[0].id)).toContain('viewBox="0 0 120 20"');
    expect(exportSvg(doc, grid.id)).toContain('translate(0 20)');
  });

  it("respects physical start alignment on both reversed flex axes", () => {
    const frame = newLayer("Frame", "page-1", null, 0, 0);
    Object.assign(frame.style, {
      display: "flex", width: "200px", height: "100px", flexDirection: "row-reverse",
      justifyContent: "start", alignItems: "start", flexWrap: "wrap-reverse",
    });
    const children = [20, 30].map(height => {
      const card = newLayer("Rectangle", frame.page, frame.id, 0, 0);
      Object.assign(card.style, { width: "40px", height: height + "px" });
      return card;
    });
    const doc = readDocument(JSON.stringify({ version: 1, elements: [frame, ...children] }));
    const svg = exportSvg(doc, frame.id);
    expect([...svg.matchAll(/translate\(([^)]+)\)/g)].map(match => match[1])).toEqual(["40 0", "0 0"]);
  });

  it("resolves nested grid percentage padding against its containing block", () => {
    const outer = newLayer("Frame", "page-1", null, 0, 0);
    outer.style.width = "400px";
    const grid = newLayer("Frame", outer.page, outer.id, 0, 0);
    Object.assign(grid.style, { display: "grid", width: "100px", padding: "10%" });
    const child = newLayer("Rectangle", outer.page, grid.id, 0, 0);
    const doc = readDocument(JSON.stringify({ version: 1, elements: [outer, grid, child] }));
    expect(exportSvg(doc, grid.id)).toContain("translate(40 40)");
  });

  it("scales stroke width and flattens groups", () => {
    expect(read(scaled).layers[1]).toMatchObject({
      x: 8,
      y: 12,
      effects: [{ fields: { width: "4px", cap: "round", color: "#000000" } }],
    });
    expect(read(ai).layers[2]).toMatchObject({
      x: 54,
      y: 8,
      effects: [{ fields: { color: "#623795" } }],
    });
    expect(read(figma).dropped).toContain("clip-path");
    expect(read(figma).layers[1].path?.fillRule).toBe("evenodd");
  });
  it("ignores executable and external content and leaves custom entities inert", () => {
    expect(read(hostile).layers[1].name).toBe("&&b;");
    expect(read(hostile).dropped).toEqual(["image"]);
  });
  it("maps viewport units, alignment, inherited gradients and symbol instances", () => {
    const { layers } = read(
      `<svg width="1in" height="48" viewBox="0 0 24 24"><defs><linearGradient id="a"><stop stop-color="blue"/></linearGradient><linearGradient id="b" href="#a"/><symbol id="s"><rect width="4" height="8" fill="url(#b)"/></symbol></defs><use href="#s" x="3"/></svg>`,
    );
    expect(layers[1]).toMatchObject({
      x: 30,
      path: { width: 8, height: 16 },
      effects: [{ fields: { type: "Linear", color: "#0000ff" } }],
    });
  });
  it("exports clipped frames, token colours, shadows, rounded rectangles and escaped multiline text", () => {
    const frame = newLayer("Frame", "page-1", null, 10, 12);
    const rect = newLayer("Rectangle", frame.page, frame.id, 2, 4);
    rect.style.borderRadius = "8px";
    rect.effects[0].fields.color = "@accent";
    rect.effects.push(newEffect("Shadow"));
    const text = newLayer("Text", frame.page, frame.id, 4, 6);
    text.text = "<one>\n&two";
    const doc = readDocument(
      JSON.stringify({
        version: 1,
        elements: [frame, rect, text],
        tokens: [{ id: "accent", name: "Accent", kind: "Color", value: "#123456" }],
      }),
    );
    const markup = exportSvg(doc, frame.id);
    for (const fragment of [
      "<clipPath",
      "<feDropShadow",
      'fill="#123456"',
      'rx="8"',
      "&lt;one&gt;",
      "&amp;two",
    ])
      expect(markup).toContain(fragment);
    expect(markup.match(/<tspan/g)).toHaveLength(2);
  });
  it("preserves child layers, text and fill opacity when exporting image fills", () => {
    const frame = newLayer("Frame", "page-1", null, 0, 0);
    const text = newLayer("Text", frame.page, frame.id, 4, 8);
    text.text = "Caption";
    for (const layer of [frame, text])
      Object.assign(layer.effects[0].fields, { type: "Image", image: "data:image/png;base64,AA==", opacity: "40%" });
    frame.style.borderRadius = "12px";
    const markup = exportSvg(readDocument(JSON.stringify({ version: 1, elements: [frame, text] })), frame.id);
    expect(markup.match(/<pattern /g)).toHaveLength(2);
    expect(markup).toContain('fill-opacity="40%"');
    expect(markup).toContain('rx="12"');
    expect(markup).toContain("<clipPath");
    expect(markup).toContain("Caption</tspan>");
  });
  it("inherits and overrides paint, multiplies group opacity and scales nested SVG coordinates", () => {
    const { layers } = read(`<svg width="40" height="40"><g opacity=".5" stroke="red" stroke-dasharray="2,4">
      <svg x="4" y="5" viewBox="0 0 10 10" width="20" height="20">
      <path stroke="inherit" stroke-opacity=".5" opacity=".5" style="fill: none" d="M0 0h3"/>
      <path display="none" d="M0 0h10"/></svg></g></svg>`);
    expect(layers).toHaveLength(2);
    expect(layers[1]).toMatchObject({
      x: 4,
      y: 5,
      style: { opacity: "25%" },
      path: { width: 6 },
      effects: [{ kind: "Stroke", fields: { color: "#ff000080", dash: "4 8", width: "2px" } }],
    });
  });
  it("bounds nesting, instances and input bytes", () => {
    expect(() => read("<svg>" + "<g>".repeat(65) + "</g>".repeat(65) + "</svg>")).toThrow(/64/);
    expect(() => read("<svg>" + "<path d='M0 0'/>".repeat(5001) + "</svg>")).toThrow(/5 000/);
    expect(() => read("é".repeat(3 << 20))).toThrow(/5 MB/);
  });
});
