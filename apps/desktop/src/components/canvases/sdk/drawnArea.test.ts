import { expect, it } from "vitest";
import { nextArea } from "./drawnArea";

const box = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
const zoom = { zoomed: true, settled: false };
const pan = { zoomed: false, settled: false };

it("draws the screen and half a screen past each edge on first sight", () => {
  expect(nextArea(null, box(0, 0, 100, 100), pan)).toEqual(box(-50, -50, 150, 150));
});

it("keeps the area while the screen stays inside it", () => {
  const area = box(-50, -50, 150, 150);
  expect(nextArea(area, box(10, 10, 110, 110), pan)).toBe(area);
});

it("grows rather than replaces on a zoom out, so nothing drawn is unmounted mid-zoom", () => {
  // Zoomed out around the centre: the screen now reaches past the old area on every side.
  expect(nextArea(box(-50, -50, 150, 150), box(-100, -100, 200, 200), zoom)).toEqual(box(-250, -250, 350, 350));
});

it("keeps a too-large area mid-zoom and lets go once the camera is still", () => {
  const fitted = box(-1000, -1000, 1000, 1000);
  const zoomedIn = box(0, 0, 100, 100);
  expect(nextArea(fitted, zoomedIn, zoom)).toBe(fitted);
  expect(nextArea(fitted, zoomedIn, { zoomed: false, settled: true })).toEqual(box(-50, -50, 150, 150));
});

it("lets a too-large area go at once on a pan", () => {
  expect(nextArea(box(-1000, -1000, 1000, 1000), box(0, 0, 100, 100), pan)).toEqual(box(-50, -50, 150, 150));
});

it("replaces the area on a pan that leaves it", () => {
  expect(nextArea(box(-50, -50, 150, 150), box(100, 0, 200, 100), pan)).toEqual(box(50, -50, 250, 150));
});

it("replaces rather than spans the area on a jump elsewhere at another zoom", () => {
  // A saved view far down the page, reopened at 200%: the box round both would draw every layer between.
  expect(nextArea(box(-50, -50, 150, 150), box(5000, 5000, 5050, 5050), zoom)).toEqual(box(4975, 4975, 5075, 5075));
});
