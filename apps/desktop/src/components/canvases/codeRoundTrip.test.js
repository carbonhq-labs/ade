import { describe, expect, it } from "vitest";
import { isJsx, jsxToHtml } from "./jsxMarkup.js";
import { codeStyle, readEffects, splitTop, tokenVariables } from "./layerCss.js";
import { newEffect } from "./model.js";

describe("jsxToHtml", () => {
  it("reads what export-jsx writes", () => {
    const jsx = `import CanvasLayer2 from "./CanvasLayer2";
export default function CanvasDesign() {
  return (
    <div id={"a"} data-name={"Card"} style={{"position":"relative","width":"320px","opacity":0.5,"left":12}}>
      <span id={"b"} style={{"fontSize":"14px"}}>{"Hello "}<span style={{"fontWeight":"700"}}>{"world"}</span></span>
      <svg id={"c"} viewBox={"0 0 10 10"} preserveAspectRatio={"none"}><path d={"M0 0L10 10"} strokeWidth={"2"}></path></svg>
      <video id={"d"} src={"data:video/mp4;base64,AA=="} />
    </div>
  );
}
`;
    expect(isJsx(jsx)).toBe(true);
    expect(jsxToHtml(jsx)).toBe(
      '<div id="a" data-name="Card" style="position: relative; width: 320px; opacity: 0.5; left: 12px">' +
        '<span id="b" style="font-size: 14px">Hello <span style="font-weight: 700">world</span></span>' +
        '<svg id="c" viewBox="0 0 10 10" preserveAspectRatio="none"><path d="M0 0L10 10" stroke-width="2"></path></svg>' +
        '<video id="d" src="data:video/mp4;base64,AA=="></video></div>',
    );
  });

  it("keeps a literal string's spaces and line breaks, and joins JSX text lines", () => {
    expect(jsxToHtml('<p>{"a  <b>\\nc"}</p>')).toBe("<p>a  &lt;b&gt;<br>c</p>");
    expect(jsxToHtml("<p>\n  Two\n  lines\n</p>")).toBe("<p>Two lines</p>");
    expect(jsxToHtml('<div>\n  <span>x</span>{" "}\n</div>')).toBe("<div><span>x</span> </div>");
  });

  it("reads a direct element from its opening tag even if its text contains a return", () => {
    expect(jsxToHtml('<span>{"return <p>Hi</p>"}</span>')).toBe("<span>return &lt;p&gt;Hi&lt;/p&gt;</span>");
  });

  it("rejects statements outside the default wrapper", () => {
    expect(() => jsxToHtml("function Helper() { return <p>Wrong</p>; } export default function App() { return <p>Right</p>; }"))
      .toThrow(/export default function/);
    expect(() => jsxToHtml("export default function App() { return <p>Right</p>; } function Helper() {}"))
      .toThrow(/export default function/);
  });

  it("writes vendor prefixes and keeps custom properties", () => {
    expect(jsxToHtml('<span style={{WebkitTextStroke: "1px red", "--x": 2, backgroundClip: "text"}}>{"t"}</span>'))
      .toBe('<span style="-webkit-text-stroke: 1px red; --x: 2; background-clip: text">t</span>');
  });

  it("reads string escapes and refuses a broken one", () => {
    expect(jsxToHtml('<p>{"\\u{1F600}\\x41\\u00e9"}</p>')).toBe("<p>😀Aé</p>");
    expect(() => jsxToHtml('<p>{"\\u{zz}"}</p>')).toThrow(/Invalid escape/);
    expect(() => jsxToHtml('<p>{"\\u{110000}"}</p>')).toThrow(/Invalid escape/);
    expect(() => jsxToHtml('<p>{"\\u{12"}</p>')).toThrow(/escape|Unterminated/);
  });

  it("refuses anything that would need running", () => {
    expect(() => jsxToHtml("<div style={{width: w}} />")).toThrow(/literal/);
    expect(() => jsxToHtml("<div>{items.map(x => x)}</div>")).toThrow(/literal/);
    expect(() => jsxToHtml("<div {...props} />")).toThrow(/Spread/);
    expect(() => jsxToHtml("<div title={`a${b}`} />")).toThrow(/Template/);
    expect(() => jsxToHtml("<><div /></>")).toThrow(/Fragments/);
    expect(() => jsxToHtml("<div /><div />")).toThrow(/one JSX element/);
  });

  it("marks components so the importer can explain them", () => {
    expect(jsxToHtml("<div id={'r'}><CanvasLayer3 /></div>")).toBe('<div id="r"><canvas-component data-component="CanvasLayer3"></canvas-component></div>');
  });

  it("tells HTML from JSX", () => {
    expect(isJsx('<div style="display:flex"><span>Inbox</span></div>')).toBe(false);
    expect(isJsx('<div style={{display: "flex"}} />')).toBe(true);
    expect(isJsx('<span>{"Inbox"}</span>')).toBe(true);
  });
});

describe("readEffects", () => {
  const field = (v) => (v === "var(--accent)" ? "@accent" : v);
  const read = (kind, css) => {
    const layer = { kind, x: 0, y: 0 };
    const declarations = css.split(/;(?![^(]*\))/).filter(Boolean).map((d) => {
      const [key, ...value] = d.split(":");
      const css = key.trim();
      return { key: css.replace(/-([a-z])/g, (_, c) => c.toUpperCase()), css, value: value.join(":").trim() };
    });
    return { layer, ...readEffects(layer, declarations, { field, tokenKind: (v) => (v === "var(--accent)" ? "Color" : null) }) };
  };

  it("reads fills, a solid color drawn as a gradient, and image fills", () => {
    const { effects } = read("Frame", 'background: linear-gradient(#ff0000, #ff0000), linear-gradient(90deg, var(--accent) 0%, #fff 40%, #000 100%), url("data:image/png;base64,AA==") center / contain no-repeat');
    expect(effects.map((e) => e.fields.type)).toEqual(["Solid", "Linear", "Image"]);
    expect(effects[0].fields.color).toBe("#ff0000");
    expect(effects[1].fields).toMatchObject({ angle: "90deg", color: "@accent", end: "#000", endAt: "100%" });
    expect(effects[1].stops).toEqual([expect.objectContaining({ color: "#fff", at: "40%" })]);
    expect(effects[2].fields).toMatchObject({ fit: "contain", image: "data:image/png;base64,AA==" });
  });

  it("reads a fill's opacity back from color-mix", () => {
    const { effects } = read("Frame", "background: color-mix(in srgb, #123456 40%, transparent)");
    expect(effects[0].fields).toMatchObject({ type: "Solid", color: "#123456", opacity: "40%" });
  });

  it("reads text color as its fill, and frame color as what children inherit", () => {
    expect(read("Text", "color: #333").effects[0].fields).toMatchObject({ type: "Solid", color: "#333" });
    const gradient = read("Text", "background: linear-gradient(90deg, red, blue); background-clip: text; color: transparent");
    expect(gradient.effects[0].fields.type).toBe("Linear");
    expect(read("Frame", "color: #333")).toMatchObject({ color: "#333", effects: [] });
  });

  it("reads shadows, filters, borders, outlines and position", () => {
    const { layer, effects, rest } = read("Frame",
      "position: absolute; left: 12px; top: -4px; box-shadow: inset 0 1px 2px var(--accent), 0px 4px 12px 0px #00000040; " +
      "filter: blur(4px) drop-shadow(0px 4px 8px #0006); backdrop-filter: saturate(150%); border: 2px dashed #ccc; " +
      "outline: 1px solid red; outline-offset: 2px; flexShrink: 0; width: 10px");
    expect([layer.x, layer.y]).toEqual([12, -4]);
    expect(effects.map((e) => e.kind)).toEqual(["Border", "Outline", "Inner shadow", "Shadow", "Filter", "Filter", "Backdrop filter"]);
    expect(effects[0].fields).toMatchObject({ width: "2px", style: "dashed", color: "#ccc", sides: "All" });
    expect(effects[1].fields.offset).toBe("2px");
    expect(effects[2].fields).toMatchObject({ x: "0", y: "1px", blur: "2px", color: "@accent" });
    expect(effects[5].fields).toMatchObject({ type: "drop-shadow", amount: "0px 4px 8px #0006" });
    expect(rest).toEqual([{ key: "width", css: "width", value: "10px" }]);
  });

  it("refuses what has no effect to hold it", () => {
    expect(() => read("Frame", "background: radial-gradient(circle at top, red, blue)")).toThrow(/stops alone/);
    expect(() => read("Frame", "filter: url(#f)")).toThrow(/filter/);
    expect(() => read("Frame", 'background: url("https://example.com/a.png")')).toThrow(/embedded/);
    expect(() => read("Frame", "left: 10%")).toThrow(/pixels/);
  });
});

describe("codeStyle", () => {
  const fill = (fields) => ({ ...newEffect("Fill"), fields: { ...newEffect("Fill").fields, ...fields } });
  it("writes one solid fill as a color, and text's as its color", () => {
    const board = { background: "linear-gradient(#f00, #f00)", boxShadow: "", backgroundClip: "text", WebkitBackgroundClip: "text", color: "transparent" };
    expect(codeStyle({ kind: "Text", effects: [fill({ color: "#f00" })] }, [], board)).toEqual({ color: "#f00" });
    expect(codeStyle({ kind: "Frame", effects: [fill({ color: "#f00", opacity: "50%" })] }, [], { background: "x" }))
      .toEqual({ background: "color-mix(in srgb, #f00 50%, transparent)" });
  });

  it("joins four equal sides into one border", () => {
    const side = "1px solid red";
    expect(codeStyle({ kind: "Frame", effects: [] }, [], { borderTop: side, borderRight: side, borderBottom: side, borderLeft: side }))
      .toEqual({ border: side });
  });
});

it("splits on top-level separators alone", () => {
  expect(splitTop("a(b, c), d")).toEqual(["a(b, c)", "d"]);
  expect(splitTop("0 1px rgb(0 0 0)", " ")).toEqual(["0", "1px", "rgb(0 0 0)"]);
});

it("uses stable variables for tokens with colliding names", () => {
  const tokens = [{ id: "a", name: "Brand primary" }, { id: "b", name: "Shared" }, { id: "c", name: "--Shared" }];
  const variables = tokenVariables(tokens);
  expect(variables.get("a")).toBe("--Brand\\20 primary");
  expect(variables.get("b")).toBe("--carbon-token-b");
  expect(variables.get("c")).toBe("--carbon-token-c");
  expect(tokenVariables([...tokens].reverse()).get("c")).toBe(variables.get("c"));
});
