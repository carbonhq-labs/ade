// Runs the site's halftone painter against a recording context and writes each Atom as SVG,
// one path per ink, so the canvas holds the mascot as editable vectors.
import { writeFileSync, mkdirSync } from "node:fs";
import { halftoneMolecule } from "../../apps/web/src/components/atoms/halftoneMolecule";
import { ATOM_LOOKS, type AtomLook } from "../../apps/web/src/components/atoms/looks";

type Pose = { yaw: number; pitch: number; roll: number; lift: number; flex: number };
const REST: Pose = { yaw: 0, pitch: 0, roll: 0, lift: 0, flex: 0 };
const VIEW = 1000;

function atomSvg(look: AtomLook, grid: number, opts: { dark?: boolean; pose?: Partial<Pose> } = {}) {
  const paths: { fill: string; d: string }[] = [];
  let d = "";
  const n = (v: number) => Math.round(v * 10) / 10;
  const ctx = {
    canvas: { width: VIEW, height: VIEW },
    fillStyle: "",
    beginPath() { d = ""; },
    moveTo() {},
    arc(x: number, y: number, r: number) {
      if (r < 0.4) return;
      d += `M${n(x - r)} ${n(y)}a${n(r)} ${n(r)} 0 1 0 ${n(2 * r)} 0a${n(r)} ${n(r)} 0 1 0 ${n(-2 * r)} 0`;
    },
    fill() { if (d) paths.push({ fill: ctx.fillStyle, d }); },
  };
  const paint = halftoneMolecule(look, grid, undefined, opts.dark ?? false);
  paint(ctx as unknown as CanvasRenderingContext2D, { ...REST, ...opts.pose }, 0, 0, 0);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${VIEW} ${VIEW}">${
    paths.map((p) => `<path fill="${p.fill}" fill-rule="nonzero" d="${p.d}"/>`).join("")}</svg>`;
}

const out = new URL("./atoms/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const hero: Record<string, Partial<Pose>> = { front: { yaw: 0.15 }, perch: { yaw: -0.25, pitch: 0.1 }, lean: { yaw: 0.45, pitch: -0.1 } };
for (const [name, pose] of Object.entries(hero)) {
  writeFileSync(`${out}carbon-${name}.svg`, atomSvg("carbon", 84, { pose }));
  writeFileSync(`${out}carbon-${name}-dark.svg`, atomSvg("carbon", 84, { pose, dark: true }));
}
// The gallery and window avatars sit small, so they take the app's coarser grids.
for (const look of ATOM_LOOKS) writeFileSync(`${out}${look}-grid.svg`, atomSvg(look, 56));
for (const look of ["carbon", "tripod", "pair"] as const) writeFileSync(`${out}${look}-avatar.svg`, atomSvg(look, 30));
