export const CELL = 24;
export const VIEWBOX = 640;

// Keep the original dither as the common mask for the SVG and moving dots.
const rows = [
  "..........ooooo.o........",
  ".......ooo.ooo.o.o.......",
  "......ooooooooooo.o.o....",
  ".....ooooooo.o.o.o.o.....",
  "...oooooooooooooooo.o.o..",
  "...ooooooooooo.o.o.o.o...",
  "..ooooooooooooooo.o.o.o..",
  ".ooooooo.ooo.o.o.o.o.....",
  ".oooooooooooooooooo.o.o.o",
  ".ooooooooo.ooo.o.o.o.o...",
  "ooooooooooooooooo.o.o.o..",
  ".ooo.ooo.ooo.o.o.o.o.....",
  "ooooooooooooooo.o.o.o.o..",
  ".o.ooo.o.o.o.o.o.o.......",
  "o.ooooooo.ooo.o.o.o.o.o..",
  ".o.o.o.o.o.o.o.o.........",
  "ooooooooooo.o.o.o.o.o...o",
  ".o.o.o.o.o.o.o...o.......",
  "..o.o.o.o.o.o.o.o.o......",
  "...o.o.o.o.o.............",
  "..o.o.o.o.o.o.o.o...o....",
  ".....o...o...............",
  "......o...o...o..........",
  ".........................",
  "........o.......o........",
];

export const dots = rows.flatMap((row, r) =>
  [...row].flatMap((mark, c) => mark === "o" ? [{ c, r }] : []),
);

/// Stagger alternate rows by half a cell, as in the footer.
export function orbDot(c: number, r: number) {
  const x = (c + 0.5 - (r & 1) * 0.5) * CELL;
  const y = (r + 0.5) * CELL;
  return { x, y, radius: CELL / 2 };
}

export const ORB_PATH = dots.map(({ c, r }) => {
  const { x, y, radius } = orbDot(c, r);
  const arc = `a${radius} ${radius} 0 1 0`;
  return `M${x - radius} ${y}${arc} ${2 * radius} 0${arc}-${2 * radius} 0z`;
}).join("");
