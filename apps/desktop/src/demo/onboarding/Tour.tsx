import { useLayoutEffect, useRef } from "react";
import AtomAvatar from "@/components/atoms/AtomAvatar";
import { ease, mix } from "./intro";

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

function Sculpture({ name }: { name: SculptureStop }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pose = useRef<Point[]>([]);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const previous = pose.current;
    const points: Point[] = [];
    pose.current = points;
    let frame = 0;
    let last = 0;
    const started = performance.now();

    function draw(now: number) {
      if (motion.matches) cancelAnimationFrame(frame);
      else frame = requestAnimationFrame(draw);
      if (now - last < 24 && !motion.matches) return;
      last = now;
      const t = motion.matches ? 0 : (now - started) / 1000;
      const sway = Math.sin(t * .7);
      const yaw = name === "Spaces" ? .42 + .17 * sway : name === "Tasks" ? .52 + .26 * t : .38 * sway;
      const pitch = name === "Spaces" ? -.2 : name === "Tasks" ? -.44 + .08 * Math.cos(t) : .16;
      const progress = motion.matches ? 1 : ease(t / .78);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = getComputedStyle(canvas).color;
      for (let i = 0; i < count; i++) {
        const [x, y, z] = position(name, i, t);
        const nx = x * Math.cos(yaw) - z * Math.sin(yaw);
        const depth = z * Math.cos(yaw) + x * Math.sin(yaw);
        const ny = y * Math.cos(pitch) - depth * Math.sin(pitch);
        const nz = depth * Math.cos(pitch) + y * Math.sin(pitch);
        const from = previous[i] ?? [0, 0, 0];
        const k = ease(progress * 1.24 - .24 * (i % 29) / 29);
        const lift = Math.sin(k * Math.PI) * .35;
        const px = mix(from[0], nx, k) + lift * Math.cos(i * 7);
        const py = mix(from[1], ny, k) + lift * Math.sin(i * 7);
        const pz = mix(from[2], nz, k);
        points[i] = [px, py, pz];
        const scale = 200 / (1 - pz * .19);
        ctx.globalAlpha = Math.min(1, .14 + .86 * ease((pz + 1.1) / 2));
        ctx.beginPath();
        ctx.arc(400 + scale * px, 320 + scale * py, 1.8 + .86 * pz, 0, tau);
        ctx.fill();
      }
    }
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
      {name === "Atoms" ? (
        <div className="onboarding-step aspect-square w-4/5 [&>canvas]:size-full!">
          <AtomAvatar look="carbon-blue" presence="idle" size={360} railIcon />
        </div>
      ) : <Sculpture name={name} />}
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
