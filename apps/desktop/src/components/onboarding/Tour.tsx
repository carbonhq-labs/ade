import { useLayoutEffect, useRef } from "react";
import { moleculeSurface } from "@/components/atoms/halftoneMolecule";
import { ATOM_COLORS } from "@/components/atoms/looks";
import { ease, mix } from "@/components/onboarding/intro";

export const tour = [
  { name: "Tasks", title: "Work in parallel", copy: "Let one agent build a feature while another writes tests in its own worktree." },
  { name: "Spaces", title: "Give your ideas a home", copy: "Write a brief, make slides or record a walkthrough. Mention a page in a task to share it with your agent." },
  { name: "Design", title: "Draw it together", copy: "Ask an agent to lay out a screen on the canvas. Every layer is yours to edit." },
  { name: "Issues", title: "Start with an issue", copy: "Type # in the composer to bring a GitHub or Linear issue into your task." },
  { name: "Automations", title: "Put work on a schedule", copy: "Give an agent a prompt and a schedule. Each run starts a fresh session." },
  { name: "Atoms", title: "Meet your Atoms", copy: "An Atom remembers how you work, follows routines and hands off tasks to project agents." },
] as const;

export type Stop = typeof tour[number]["name"];
type SculptureStop = Exclude<Stop, "Atoms">;
const tau = Math.PI * 2;
const count = 2880;
type Point = [number, number, number];

function house() {
  const points: Point[] = [];
  for (let x = -16; x <= 16; x++) {
    for (let y = -20 + Math.abs(x); y <= 17; y++) {
      if (Math.abs(x) < 5 && y > 2) continue;
      if (Math.hypot(x, y + 9) < 3.2) continue;
      points.push([x, y, 12]);
    }
  }
  for (let z = -12; z < 12; z++) {
    for (let y = -4; y <= 17; y++) {
      if (Math.abs(z) < 6 && Math.abs(y - 5) < 6 && z !== 0 && y !== 5) continue;
      points.push([16, y, z]);
    }
  }
  for (let x = -19; x <= 19; x++) {
    for (let z = -14; z <= 14; z++) points.push([x, -21 + Math.abs(x), z]);
  }
  for (let x = 9; x <= 13; x++) {
    for (let y = -19; y < x - 21; y++) points.push([x, y, -4]);
  }
  return points.map(([x, y, z]): Point => [x / 20, y / 20, z / 20]);
}

function painting() {
  const points: Point[] = [];
  for (let x = -36; x <= 36; x++) {
    const peak = Math.min(Math.abs(x + 13) - 10, Math.abs(x - 15) - 4);
    for (let y = -27; y <= 27; y++) {
      const edge = Math.min(36 - Math.abs(x), 27 - Math.abs(y));
      if (edge < 3) {
        points.push([x, y, 4 - edge], [x, y, -edge]);
      } else if (edge > 5) {
        const sun = Math.hypot(x - 10, y + 12) < 5.5;
        const ridge = y >= peak && y <= 9 && (y < peak + 3 || (x + y) % 2 === 0);
        const water = y > 10 && y % 3 === 0 && Math.sin(x / 4 + y) > -.4;
        if (sun || ridge || water) points.push([x, y, sun ? 1 : 0]);
      }
    }
  }
  return points.map(([x, y, z]): Point => [x / 31, y / 31, z / 31]);
}

const models = { Spaces: house(), Design: painting() };

/// Reuse the same point indices across scenes so an interrupted turn starts at the last painted pose.
function position(stop: SculptureStop, i: number, time: number): Point {
  const u = (i % 120) / 120;
  const v = Math.floor(i / 120) / 24;
  const a = u * tau;
  const band = Math.floor(v * 3);
  switch (stop) {
    case "Tasks": {
      const t = a + time * .47;
      const r = .86 + (v * 3 % 1) * .26;
      return [r * Math.cos(t), (band - 1) * .47 + .22 * Math.sin(t * 2 + time), r * Math.sin(t)];
    }
    case "Spaces":
    case "Design": {
      const model = models[stop];
      return model[Math.floor(i * model.length / count)];
    }
    case "Issues": {
      const b = v * tau;
      const r = .8 + .23 * Math.cos(b);
      return [r * Math.cos(a), r * Math.sin(a), .23 * Math.sin(b) + .3 * Math.sin(2 * a + time)];
    }
    case "Automations": {
      const hand = v < .17;
      const angle = hand ? time * (v < .08 ? .18 : 1.25) : a;
      const r = hand ? u * (v < .08 ? .5 : .73) : .98 - (i % 10 === 0 ? .24 : .095) * v;
      return [r * Math.sin(angle), -r * Math.cos(angle), hand ? v : .14 * Math.sin(tau * v)];
    }
  }
}

type Dot = { x: number; y: number; z: number; radius: number; alpha: number; blue: number };
const duration = .78;

function atomPose() {
  const project = moleculeSurface("carbon", 360);
  const dots: Dot[] = [];
  return (time: number) => {
    // Hold the print grid still while particles land, then resume the Atom’s idle turn.
    if (time === 0 && dots.length) return dots;
    const visit = project({ yaw: time * .28, pitch: 0, roll: 0, lift: .06 * Math.sin(tau * time / 6), flex: 0 });
    dots.length = 0;
    for (const blue of [0, 1]) {
      visit(blue, 640, (x, y, radius) => {
        dots.push({ x: (x - 320) / 200, y: (y - 320) / 200, z: 0, radius, alpha: 1, blue });
      });
    }
    return dots;
  };
}

function Sculpture({ name }: { name: Stop }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pose = useRef<Dot[]>([]);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const previous = pose.current;
    const points: Dot[] = [];
    pose.current = points;
    const atom = name === "Atoms" ? atomPose() : undefined;
    let frame = 0;
    let last = 0;
    const started = performance.now();

    const draw = (now: number) => {
      if (motion.matches) cancelAnimationFrame(frame);
      else frame = requestAnimationFrame(draw);
      if (now - last < 24 && !motion.matches) return;
      last = now;
      const t = motion.matches ? 0 : (now - started) / 1000;
      const sway = Math.sin(t * .7);
      const yaw = name === "Spaces" ? .42 + .17 * sway : name === "Tasks" ? .52 + .26 * t : .38 * sway;
      const pitch = name === "Spaces" ? -.2 : name === "Tasks" ? -.44 + .08 * Math.cos(t) : .16;
      const progress = motion.matches ? 1 : ease(t / duration);
      const dots = atom?.(Math.max(0, t - duration));
      const foreground = getComputedStyle(canvas).color;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = foreground;
      let ink = 0;
      for (let i = 0; i < count; i++) {
        const dot = dots?.[i % dots.length];
        let nx: number, ny: number, nz: number;
        if (name === "Atoms") {
          ({ x: nx, y: ny, z: nz } = dot!);
        } else {
          const [x, y, z] = position(name, i, t);
          nx = x * Math.cos(yaw) - z * Math.sin(yaw);
          const depth = z * Math.cos(yaw) + x * Math.sin(yaw);
          ny = y * Math.cos(pitch) - depth * Math.sin(pitch);
          nz = depth * Math.cos(pitch) + y * Math.sin(pitch);
        }
        const from = previous[i];
        const k = ease(progress * 1.24 - .24 * (i % 29) / 29);
        const lift = Math.sin(k * Math.PI) * .35;
        const x = mix(from?.x ?? 0, nx, k) + lift * Math.cos(i * 7);
        const y = mix(from?.y ?? 0, ny, k) + lift * Math.sin(i * 7);
        const z = mix(from?.z ?? 0, nz, k);
        const scale = 200 / (1 - z * .19);
        // Extra particles converge on the same print dots and shrink out of view.
        const target = dots && i >= dots.length ? 0 : dot?.radius ?? 1.8 + .86 * nz;
        const radius = mix(from?.radius ?? 1.8, target, k);
        const alpha = mix(from?.alpha ?? .14, dot?.alpha ?? .14 + .86 * ease((nz + 1.1) / 2), k);
        const blue = mix(from?.blue ?? 0, dot?.blue ?? 0, k);
        points[i] = { x, y, z, radius, alpha, blue };
        if (radius <= 0) continue;
        ctx.globalAlpha = alpha;
        if (blue !== ink) {
          ctx.fillStyle = blue === 0 ? foreground : blue === 1 ? ATOM_COLORS.blue
            : `color-mix(in srgb, ${foreground}, ${ATOM_COLORS.blue} ${blue * 100}%)`;
          ink = blue;
        }
        ctx.beginPath();
        ctx.arc(400 + scale * x, 320 + scale * y, radius, 0, tau);
        ctx.fill();
      }
    };
    const redraw = () => { cancelAnimationFrame(frame); draw(performance.now()); };
    redraw();
    motion.addEventListener("change", redraw);
    return () => { cancelAnimationFrame(frame); motion.removeEventListener("change", redraw); };
  }, [name]);
  return <canvas ref={ref} width="800" height="640" className="w-full" aria-hidden />;
}

export default function Tour({ name, jump }: { name: Stop; jump: (stop: Stop) => void }) {
  const index = tour.findIndex(stop => stop.name === name);
  const { title, copy } = tour[index];
  return <>
    <div className="mx-auto grid aspect-5/4 w-[min(48dvh,90vw,540px)] max-w-full place-items-center">
      <Sculpture name={name} />
    </div>
    <div key={name} className="onboarding-step">
      <div className="mb-3 text-sm text-muted-foreground">{name} · {index + 1} of {tour.length}</div>
      <h1 className="text-[clamp(30px,5vw,50px)] leading-tight font-medium tracking-[-.045em]">{title}</h1>
      <p className="mx-auto mt-3 min-h-[72px] max-w-[440px] text-base leading-6 text-balance text-muted-foreground">{copy}</p>
    </div>
    <nav aria-label="Tour" className="mt-1 flex justify-center">
      {tour.map(stop => (
        <button key={stop.name} type="button" aria-label={stop.name} aria-current={name === stop.name ? "step" : undefined}
          className="group grid size-6 cursor-pointer place-items-center rounded-full" onClick={() => jump(stop.name)}>
          <span className="size-1.5 rounded-full bg-foreground/20 group-hover:bg-foreground/50 group-aria-[current=step]:bg-foreground" />
        </button>
      ))}
    </nav>
  </>;
}
