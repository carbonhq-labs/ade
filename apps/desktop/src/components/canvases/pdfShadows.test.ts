import { describe, expect, it } from "vitest";
import { cornerRadii, parseShadows } from "./pdfShadows";

describe("parseShadows", () => {
  it("splits a computed list on top-level commas only", () => {
    expect(parseShadows("rgb(85, 85, 85) 0px 0px 0px 1.5px, rgba(0, 0, 0, 0.35) 0px 6px 18px 0px")).toEqual([
      { color: "rgb(85, 85, 85)", x: 0, y: 0, blur: 0, spread: 1.5, inset: false },
      { color: "rgba(0, 0, 0, 0.35)", x: 0, y: 6, blur: 18, spread: 0, inset: false },
    ]);
  });

  it("reads inset and negative lengths", () => {
    expect(parseShadows("color(srgb 0 0 0 / 0.4) -2px 12.4px 37.2px -3px inset")).toEqual([
      { color: "color(srgb 0 0 0 / 0.4)", x: -2, y: 12.4, blur: 37.2, spread: -3, inset: true },
    ]);
  });

  it("answers nothing for none and keeps what it cannot read", () => {
    expect(parseShadows("none")).toEqual([]);
    expect(parseShadows("red 1em 2em")).toEqual(["red 1em 2em"]);
  });
});

describe("cornerRadii", () => {
  it("resolves percentages and elliptical corners", () => {
    expect(cornerRadii(["50%", "10px 20px", "0px", "4px"], 200, 100)).toEqual([[100, 50], [10, 20], [0, 0], [4, 4]]);
  });

  it("shrinks every corner when two overlap along a side", () => {
    expect(cornerRadii(["60px", "60px", "60px", "60px"], 100, 300)).toEqual([[50, 50], [50, 50], [50, 50], [50, 50]]);
  });
});
