import { describe, expect, it } from "vitest";
import { newLayer, type Document, type Layer } from "./document";
import {
  alignedOffset,
  autoGap,
  columnsValue,
  cssParts,
  flowOf,
  gaps,
  gridColumns,
  joinGaps,
  joinSides,
  padPatch,
  padValue,
  rotated,
  sides,
  sizingOf,
  switchFlow,
  withSizing,
} from "./layoutModel";

const tokens = [{ id: "s", kind: "Spacing" as const, name: "Space", value: "8px" }];

function frameWith(style: Record<string, string>) {
  const frame = newLayer("Frame", "p", null, 0, 0);
  Object.assign(frame.style, style);
  return frame;
}

describe("flowOf", () => {
  it("reads reversed directions as their axis and grid as grid", () => {
    expect(flowOf({ display: "block" })).toBe("free");
    expect(flowOf({ display: "flex", flexDirection: "row-reverse" })).toBe("horizontal");
    expect(flowOf({ display: "flex", flexDirection: "column-reverse" })).toBe("vertical");
    expect(flowOf({ display: "flex" })).toBe("horizontal");
    expect(flowOf({ display: "grid" })).toBe("grid");
  });
});

describe("grid columns", () => {
  it("round-trips the written track list and clamps to 1–64", () => {
    expect(gridColumns({ gridTemplateColumns: columnsValue(3) })).toBe(3);
    expect(columnsValue(0)).toBe("repeat(1, minmax(0, 1fr))");
    expect(columnsValue(80)).toBe("repeat(64, minmax(0, 1fr))");
    expect(gridColumns({ gridTemplateColumns: "100px 1fr" })).toBeUndefined();
  });
});

describe("alignment pad", () => {
  it("maps columns to justify on a row and to align on a column", () => {
    expect(padPatch({}, "horizontal", "end", "center")).toEqual({ justifyContent: "flex-end", alignItems: "center" });
    expect(padPatch({}, "vertical", "end", "center")).toEqual({ alignItems: "flex-end", justifyContent: "center" });
    expect(padPatch({}, "grid", "end", "start")).toEqual({ justifyItems: "end", alignItems: "start" });
  });
  it("keeps space-between when Gap is Auto", () => {
    const style = { display: "flex", flexDirection: "row", justifyContent: "space-between" };
    expect(autoGap(style)).toBe(true);
    expect(padPatch(style, "horizontal", "start", "end")).toEqual({ alignItems: "flex-end" });
  });
  it("maps cells to the screen in reversed flows", () => {
    const row = { display: "flex", flexDirection: "row-reverse", justifyContent: "flex-start", alignItems: "flex-start" };
    expect(padValue(row, "horizontal")).toEqual({ x: "end", y: "start" });
    expect(padPatch(row, "horizontal", "start", "end")).toEqual({ justifyContent: "flex-end", alignItems: "flex-end" });
    const column = { display: "flex", flexDirection: "column-reverse", flexWrap: "wrap-reverse" };
    expect(padPatch(column, "vertical", "start", "start")).toEqual({ alignItems: "flex-end", justifyContent: "flex-end" });
    // `start` is physical, so reversal does not move it.
    expect(padValue({ ...row, justifyContent: "start" }, "horizontal").x).toBe("start");
  });
  it("selects nothing for stretch or baseline", () => {
    expect(padValue({ justifyContent: "center", alignItems: "stretch" }, "horizontal")).toEqual({ x: "center", y: undefined });
    expect(padValue({}, "horizontal")).toEqual({ x: "start", y: undefined });
  });
});

describe("sides and gaps", () => {
  it("parses shorthands and writes the shortest one back", () => {
    expect(sides("8px 16px")).toEqual(["8px", "16px", "8px", "16px"]);
    expect(sides("@s")).toEqual(["@s", "@s", "@s", "@s"]);
    expect(joinSides(["4px", "4px", "4px", "4px"], tokens)).toBe("4px");
    expect(joinSides(["4px", "8px", "4px", "8px"], tokens)).toBe("4px 8px");
    expect(joinSides(["1px", "2px", "3px", "2px"], tokens)).toBe("1px 2px 3px");
    expect(joinSides(["1px", "2px", "3px", "4px"], tokens)).toBe("1px 2px 3px 4px");
  });
  it("keeps calc and other functions whole", () => {
    expect(cssParts("calc(8px + 2px) min(4px, 1vw)")).toEqual(["calc(8px + 2px)", "min(4px, 1vw)"]);
    expect(sides("calc(1rem + 2px) 16px")).toEqual(["calc(1rem + 2px)", "16px", "calc(1rem + 2px)", "16px"]);
    expect(joinSides(["calc(1rem + 2px)", "4px", "calc(1rem + 2px)", "4px"], tokens)).toBe("calc(1rem + 2px) 4px");
    expect(gaps("calc(2px * 3) 10px")).toEqual(["calc(2px * 3)", "10px"]);
  });
  it("opens a token that holds several values", () => {
    const pair = [{ id: "p", kind: "Spacing" as const, name: "Pair", value: "4px 8px" }];
    expect(sides("@p", pair)).toEqual(["4px", "8px", "4px", "8px"]);
  });
  it("keeps a token only when it covers every side", () => {
    expect(joinSides(["@s", "@s", "@s", "@s"], tokens)).toBe("@s");
    expect(joinSides(["@s", "12px", "@s", "12px"], tokens)).toBe("8px 12px");
    expect(gaps("@s")).toEqual(["@s", "@s"]);
    expect(joinGaps(["@s", "4px"], tokens)).toBe("8px 4px");
    expect(joinGaps(["@s", "@s"], tokens)).toBe("@s");
  });
});

describe("sizing", () => {
  const child = (style: Record<string, string>): Layer => ({ ...newLayer("Rectangle", "p", "f", 0, 0), style });

  it("fills a grid cell with 100% and nothing else", () => {
    expect(sizingOf(child({ width: "100%" }), "width", "grid")).toBe("fill");
    expect(sizingOf(child({ width: "100%" }), "width", "horizontal")).toBe("fixed");
    expect(sizingOf(child({ width: "fit-content" }), "width", "horizontal")).toBe("hug");
    expect(sizingOf(child({ width: "calc(50% - 8px)" }), "width", "grid")).toBe("fixed");
  });
  it("writes one key per mode and no child flags", () => {
    expect(withSizing(child({ width: "120px" }), "width", "fill").style).toEqual({ width: "100%" });
    expect(withSizing(child({ width: "100%" }), "width", "fixed", 180.4).style).toEqual({ width: "180px" });
    expect(withSizing(child({ height: "40px" }), "height", "hug").style).toEqual({ height: "fit-content" });
  });
});

describe("alignedOffset", () => {
  it("aligns the box, or its rotated bounds", () => {
    expect(alignedOffset("start", 400, 100, 50, 0)).toBe(0);
    expect(alignedOffset("center", 400, 100, 50, 0)).toBe(150);
    expect(alignedOffset("end", 400, 100, 50, 0)).toBe(300);
    // Rotated 90°, a 100×50 box is 50 wide on screen and sits 25px inside its stored offset.
    expect(alignedOffset("start", 400, 100, 50, 90)).toBe(-25);
    expect(alignedOffset("end", 400, 100, 50, 90)).toBe(325);
  });
  it("rotates by a quarter turn and wraps", () => {
    expect(rotated("0deg", 90)).toBe("90deg");
    expect(rotated("300deg", 90)).toBe("30deg");
    expect(rotated("0deg", -45)).toBe("315deg");
  });
});

describe("switchFlow", () => {
  const frame = frameWith({ display: "block", width: "300px", height: "200px" });
  const a = { ...newLayer("Rectangle", "p", frame.id, 10, 120), name: "a" };
  const b = { ...newLayer("Rectangle", "p", frame.id, 200, 10), name: "b" };
  const doc: Document = { version: 1, pages: [{ id: "p", name: "P", background: "#000" }], elements: [frame, a, b], tokens: [] };
  const none = () => undefined;

  it("keeps document order when entering a flow", () => {
    const vertical = switchFlow(doc, frame.id, "vertical", none);
    expect(vertical.elements.map((l) => l.name)).toEqual(["Frame", "a", "b"]);
    expect(vertical.elements[0].style).toMatchObject({ display: "flex", flexDirection: "column" });
  });

  it("writes a default grid of three columns that starts at the top left", () => {
    const style = switchFlow(doc, frame.id, "grid", none).elements[0].style;
    expect(style.gridTemplateColumns).toBe("repeat(3, minmax(0, 1fr))");
    expect(style.justifyItems).toBe("start");
    expect(padValue(style, "grid")).toEqual({ x: "start", y: "start" });
  });

  it("refuses to leave a flow while a child is not drawn", () => {
    const flowing = { ...doc, elements: [{ ...frame, style: { ...frame.style, display: "flex" } }, a, b] };
    const onlyA = (id: string) => (id === a.id ? { x: 1, y: 2, w: 3, h: 4 } : undefined);
    expect(switchFlow(flowing, frame.id, "free", onlyA)).toBe(flowing);
  });

  it("keeps a reversed direction when changing axis", () => {
    const reversed = { ...doc, elements: [{ ...frame, style: { ...frame.style, display: "flex", flexDirection: "row-reverse" } }, a, b] };
    expect(switchFlow(reversed, frame.id, "vertical", none).elements[0].style.flexDirection).toBe("column-reverse");
  });

  it("keeps relative and stretched children at their measured size when leaving a padded flex frame", () => {
    const flowing = { ...doc, elements: [
      { ...frame, style: { ...frame.style, display: "flex", padding: "0px 10px" } },
      { ...a, style: { ...a.style, width: "100%" } },
      { ...b, style: { ...b.style, width: "auto" } },
    ] };
    const free = switchFlow(flowing, frame.id, "free", () => ({ x: 10, y: 0, w: 280, h: 60 }));
    expect(free.elements.slice(1).map(child => child.style.width)).toEqual(["280px", "280px"]);
  });

  it("writes measured offsets back when leaving a flow", () => {
    const flowing = {
      ...doc,
      elements: [
        { ...frame, style: { ...frame.style, display: "flex", flexDirection: "row", width: "fit-content" } },
        { ...a, style: { ...a.style, width: "100%" } },
        b,
      ],
    };
    const boxes: Record<string, { x: number; y: number; w: number; h: number }> = {
      [frame.id]: { x: 0, y: 0, w: 260, h: 200 },
      [a.id]: { x: 16, y: 16, w: 140.6, h: 80 },
      [b.id]: { x: 160, y: 16, w: 120, h: 80 },
    };
    const free = switchFlow(flowing, frame.id, "free", (id) => boxes[id]);
    const [f, ca, cb] = free.elements;
    expect(f.style).toMatchObject({ display: "block", width: "260px" });
    expect([ca.x, ca.y, ca.style.width]).toEqual([16, 16, "100%"]);
    expect([cb.x, cb.y]).toEqual([160, 16]);
    expect(free.elements.map((l) => l.name)).toEqual(["Frame", "a", "b"]);
  });
});
