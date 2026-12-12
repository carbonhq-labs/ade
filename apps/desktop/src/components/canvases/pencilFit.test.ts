import { expect, it } from "vitest";
import { pencilFit } from "./pencilFit";
it("fits a closed cubic loop from noisy, repeated samples", () => {
  const samples = Array.from({ length: 101 }, (_, i) => ({
    x: 40 * Math.cos((i * Math.PI) / 50),
    y: 40 * Math.sin((i * Math.PI) / 50),
  }));
  const path = pencilFit(
    samples.flatMap((p) => [p, p]),
    1,
  );
  expect(path.closed).toBe(true);
  expect(path.points.length).toBeLessThan(20);
  expect(path.points.every((p) => p.in && p.out)).toBe(true);
});
it("uses screen distance for closure and preserves open endpoints", () => {
  const line = [
    { x: 0, y: 0 },
    { x: 40, y: 20 },
    { x: 6, y: 0 },
  ];
  expect(pencilFit(line, 1).closed).toBe(true);
  const open = pencilFit(line, 2);
  expect(open.closed).toBe(false);
  expect(open.points.at(-1)).toMatchObject(line[2]);
});
