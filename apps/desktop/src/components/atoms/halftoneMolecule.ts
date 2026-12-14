import type { AtomLook } from "./looks";
import { MODELS, type Point } from "./moleculeGeometry";

// The homepage's 30° perspective camera, cropped around the molecule.
const CAMERA = 3.3 / (Math.tan(Math.PI / 12) * 0.62);
const FIELD = 2 * CAMERA * Math.tan(Math.PI / 12) * 0.655;

export type Orientation = { yaw: number; pitch: number; roll: number; lift: number; flex: number };

const STEM_TOP: Point = [0, 2.26, 0];
const STOP_DOT: Point = [0, -2.04, 0];
const STEM_FOOT: Point = [0, -0.35, 0];
const LAMP_STEPS = 6;

function between(a: Point, b: Point, t: number): Point {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

// Walking each bond in both directions keeps the light continuous across forks and loop boundaries.
function bondWalk(bonds: readonly (readonly [number, number])[], root: number) {
  const visited = new Set<number>();
  const path = [root];
  function walk(node: number) {
    bonds.forEach(([a, b], i) => {
      if (visited.has(i) || (a !== node && b !== node)) return;
      visited.add(i);
      const next = a === node ? b : a;
      path.push(next);
      walk(next);
      path.push(node);
    });
  }
  walk(root);
  return path;
}

/** Trace the visible surface at each print dot. Bonds and spheres share a depth buffer. */
export function moleculeSurface(look: AtomLook, size: number) {
  const model = MODELS[look];
  const basePitch = ["carbon", "spindle", "octa"].includes(look) ? 0.9 : -0.34;
  const colored = model.points.map((_, i) => model.cores.includes(i));
  const radius = colored.map((core) => core ? 1 : 0.72);
  const scale = 3.32 / Math.max(...model.points.map((p, i) => Math.hypot(...p) + radius[i]));
  const grid = Math.min(84, Math.max(28, Math.round(size * 1.1)));
  const step = FIELD / grid;
  const depth = new Float32Array(grid * grid);
  const dots = new Float32Array(grid * grid);
  const inks = new Uint8Array(grid * grid);

  const root = model.cores[0];
  const walk = bondWalk(model.bonds, root);
  let foldAmount = 0;
  let lamp: Point | undefined;
  let brightness = 0;

  function visit(center: Point, extent: Point, hit: (i: number, x: number, y: number, dx: number, dy: number) => void) {
    // Conservatively project a 3D bounding box before tracing any rays.
    const near = CAMERA / (CAMERA - center[2] - extent[2]);
    const far = CAMERA / (CAMERA - center[2] + extent[2]);
    const left = center[0] - extent[0], right = center[0] + extent[0];
    const top = center[1] + extent[1], bottom = center[1] - extent[1];
    const x0 = Math.max(0, Math.floor(grid / 2 + Math.min(left * near, left * far) / step) - 1);
    const x1 = Math.min(grid, Math.ceil(grid / 2 + Math.max(right * near, right * far) / step));
    const y0 = Math.max(0, Math.floor(grid / 2 - Math.max(top * near, top * far) / step));
    const y1 = Math.min(grid, Math.ceil(grid / 2 - Math.min(bottom * near, bottom * far) / step));
    for (let row = y0; row < y1; row++) {
      const y = (grid / 2 - row - 0.5) * step;
      for (let col = x0; col < x1; col++) {
        const x = (col - grid / 2 + 0.5 + (row % 2) / 2) * step;
        hit(row * grid + col, x, y, -x / CAMERA, -y / CAMERA);
      }
    }
  }

  function shade(i: number, z: number, nx: number, ny: number, nz: number, core: boolean, x: number, y: number) {
    if (z <= depth[i]) return;
    depth[i] = z;
    const key = Math.max(0, (-5 * nx + 6 * ny + 6 * nz) / Math.sqrt(97));
    const rim = Math.max(0, (5 * nx - 2 * ny - 4 * nz) / Math.sqrt(45));
    const diffuse = 0.35 * (0.63 + 0.37 * ny) + 0.83 * key + 0.16 * rim;
    const light = Math.min(1, 1.055 * Math.pow(diffuse, 1 / 2.4) - 0.055);
    const luminance = (core ? 0.25 : 0.95 - 0.70 * foldAmount) * light;
    dots[i] = 0.56 * Math.sqrt(Math.min(1, 0.1 + (1 - luminance) * 1.15));
    let glow = 0;
    if (lamp) {
      const dx = x - lamp[0], dy = y - lamp[1], dz = z - lamp[2];
      glow = brightness * Math.max(0, 1 - (dx * dx + dy * dy + dz * dz) / (2.65 * scale * scale));
      dots[i] += 0.09 * glow;
    }
    inks[i] = 2 * Math.round(LAMP_STEPS * glow) + Number(core);
  }

  function sphere(p: Point, r: number, core: boolean) {
    visit(p, [r, r, r], (i, x, y, dx, dy) => {
      const ox = x - p[0], oy = y - p[1], oz = -p[2];
      const a = 1 + dx * dx + dy * dy, b = ox * dx + oy * dy + oz;
      const disc = b * b - a * (ox * ox + oy * oy + oz * oz - r * r);
      if (disc <= 0) return;
      const z = (Math.sqrt(disc) - b) / a;
      shade(i, z, (ox + dx * z) / r, (oy + dy * z) / r, (oz + z) / r, core, x + dx * z, y + dy * z);
    });
  }

  function bond(p: Point, q: Point, rA: number, rB: number, coreA: boolean, coreB: boolean) {
    const vx = q[0] - p[0], vy = q[1] - p[1], vz = q[2] - p[2];
    const length = Math.hypot(vx, vy, vz);
    if (length < 0.0001) return;
    const ux = vx / length, uy = vy / length, uz = vz / length;
    const taper = (rB - rA) / length;
    const r = Math.max(rA, rB);
    visit([p[0] + vx / 2, p[1] + vy / 2, p[2] + vz / 2],
      [Math.abs(vx) / 2 + r, Math.abs(vy) / 2 + r, Math.abs(vz) / 2 + r], (i, x, y, dx, dy) => {
        const ox = x - p[0], oy = y - p[1], oz = -p[2];
        const along = ox * ux + oy * uy + oz * uz, slope = dx * ux + dy * uy + uz;
        // Intersect the ray with a tapered bond. A zero taper gives the usual cylinder.
        const rayRadius = rA + along * taper, radiusSlope = slope * taper;
        const a = 1 + dx * dx + dy * dy - slope * slope - radiusSlope * radiusSlope;
        const b = ox * dx + oy * dy + oz - along * slope - rayRadius * radiusSlope;
        const disc = b * b - a * (ox * ox + oy * oy + oz * oz - along * along - rayRadius * rayRadius);
        if (disc <= 0 || Math.abs(a) < 1e-8) return;
        const z = (Math.sqrt(disc) - b) / a, h = along + z * slope;
        if (h < 0 || h > length) return;
        const surfaceRadius = rA + taper * h;
        const normalHeight = h + surfaceRadius * taper;
        const normalLength = surfaceRadius * Math.sqrt(1 + taper * taper);
        shade(i, z, (ox + z * dx - ux * normalHeight) / normalLength, (oy + z * dy - uy * normalHeight) / normalLength,
          (oz + z - uz * normalHeight) / normalLength, h < length / 2 ? coreA : coreB, x + dx * z, y + dy * z);
      });
  }

  function visitInk(ink: number, width: number, dot: (x: number, y: number, radius: number) => void) {
    const cell = width / grid;
    for (let i = 0; i < depth.length; i++) {
      if (depth[i] === -Infinity || inks[i] !== ink) continue;
      const row = Math.floor(i / grid);
      dot((i % grid + 0.5 + (row % 2) / 2) * cell, (row + 0.5) * cell, dots[i] * cell);
    }
  }

  return (pose: Orientation, fold = 0, signal = 0, signalAge = 0) => {
    const yaw = pose.yaw + 0.3, pitch = basePitch + pose.pitch, roll = -0.7 + pose.roll;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll), ch = Math.cos(0.55), sh = Math.sin(0.55);
    const points = model.points.map(([x, y, z]): Point => {
      // Slight torsion at the joints. The sphere radii stay fixed in world space.
      const joint = 0.2 + pose.flex * x / 2.6;
      const jx = x * Math.cos(joint) - y * Math.sin(joint), jy = x * Math.sin(joint) + y * Math.cos(joint);
      const tx = cy * jx + sy * z, tz = -sy * jx + cy * z;
      const ty = cp * jy - sp * tz, pz = sp * jy + cp * tz;
      const rx = cr * tx - sr * ty, ry = sr * tx + cr * ty;
      return [scale * rx, scale * (ch * ry - sh * pz) + pose.lift, scale * (sh * ry + ch * pz)];
    });
    foldAmount = fold;
    const nodes = fold ? points.map((p, i) => between(p, i === root ? STOP_DOT : STEM_TOP, fold)) : points;
    const foot = fold ? between(points[root], STEM_FOOT, fold) : points[root];
    const step = (signalAge / 0.72) % (walk.length - 1);
    const edge = Math.floor(step);
    lamp = signal ? between(nodes[walk[edge]], nodes[walk[edge + 1]], step - edge) : undefined;
    brightness = signal;

    depth.fill(-Infinity);
    nodes.forEach((p, i) => sphere(p, radius[i] * scale * (1 - fold) + 0.63 * fold, colored[i]));
    const stemRadius = 0.3 * scale * (1 - fold);
    const lower = stemRadius + 0.40 * fold, upper = stemRadius + 0.63 * fold;
    if (fold) sphere(foot, lower, false);
    for (const [a, b] of model.bonds) {
      bond(a === root ? foot : nodes[a], b === root ? foot : nodes[b],
        a === root ? lower : upper, b === root ? lower : upper, colored[a], colored[b]);
    }

    return visitInk;
  };
}

export function halftoneMolecule(look: AtomLook, size: number, color?: string, dark = false) {
  const project = moleculeSurface(look, size);
  const model = MODELS[look];
  const baseInks = [dark ? "#f3f3f2" : "#0c0c0d", color ?? model.color];
  const palette = [...baseInks];
  for (let level = 1; level <= LAMP_STEPS; level++) {
    for (const ink of baseInks) {
      palette.push(`color-mix(in srgb, ${ink}, #ffbd38 ${100 * level / LAMP_STEPS}%)`);
    }
  }

  return (ctx: CanvasRenderingContext2D, pose: Orientation, fold: number, signal: number, signalAge: number) => {
    const visitInk = project(pose, fold, signal, signalAge);
    for (let ink = 0; ink < (signal ? palette.length : 2); ink++) {
      ctx.fillStyle = ink === 0 && fold
        ? `color-mix(in srgb, ${baseInks[0]}, ${baseInks[1]} ${fold * 100}%)`
        : palette[ink];
      ctx.beginPath();
      visitInk(ink, ctx.canvas.width, (x, y, r) => {
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, Math.PI * 2);
      });
      ctx.fill();
    }
  };
}
