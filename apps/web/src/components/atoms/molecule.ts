import { halftoneMolecule, type Orientation } from "./halftoneMolecule";
import type { AtomLook, AtomPresence } from "./looks";

const TAU = 2 * Math.PI;
const COMPLETION_SPINS = 2;
const SPIN_SECONDS = 0.48 * COMPLETION_SPINS;

type Pose = Orientation & { speed: number };

const REST: Record<AtomPresence, Pose> = {
  idle:     { speed: 0.28, yaw:  0.00, pitch:  0.00, roll:  0.00, lift: 0.00, flex:  0.00 },
  thinking: { speed: 0,    yaw: -0.22, pitch:  0.17, roll: -0.08, lift: 0.04, flex:  0.08 },
  working:  { speed: 1.60, yaw:  0.20, pitch: -0.12, roll:  0.12, lift: 0.00, flex:  0.03 },
  waiting:  { speed: 0,    yaw: -0.72, pitch: -0.22, roll: -0.08, lift:-0.08, flex: -0.06 },
  blocked:  { speed: 0,    yaw:  0.65, pitch:  0.12, roll:  0.05, lift: 0.04, flex:  0.14 },
  done:     { speed: 0,    yaw:  0.35, pitch:  0.04, roll:  0.00, lift: 0.00, flex:  0.00 },
};

function pulse(t: number, start: number, duration: number) {
  const phase = (t - start) / duration;
  return phase <= 0 || phase >= 1 ? 0 : Math.sin(Math.PI * phase) ** 2;
}

function motionAt(state: AtomPresence, t: number): Pose {
  const pose = { ...REST[state] };
  switch (state) {
    case "idle":
      pose.lift += 0.06 * Math.sin(TAU * t / 6);
      break;
    case "working": {
      const windup = pulse(t, 0, 0.28);
      pose.yaw -= 0.35 * windup;
      pose.flex -= 0.15 * windup;
      break;
    }
    case "waiting": {
      const breath = pulse(t % 4.4, 0.4, 2.8);
      pose.pitch += 0.24 * breath;
      pose.flex += 0.18 * breath;
      pose.lift += 0.10 * breath;
      break;
    }
  }
  return pose;
}

function completionTurn(age: number) {
  const t = Math.min(1, age / SPIN_SECONDS);
  return COMPLETION_SPINS * TAU * t * t * (3 - 2 * t);
}

/** Retarget the current pose in place so a second state change can interrupt the first. */
export function molecule(model: AtomLook, seed: number, initial: AtomPresence, size: number, color?: string, dark = false) {
  const render = halftoneMolecule(model, size, color, dark);
  const seedSteps = model === "carbon" ? 144 : 64;
  const pose = { ...REST[initial] };
  const keys = Object.keys(pose) as (keyof Pose)[];
  const start = (seed % seedSteps) * TAU / seedSteps;
  let turn = start;
  let state = initial;
  // A completion or a block already on screen at mount starts settled. The block is
  // the site's addition: a deck surface mounts off screen and may never wake to fold.
  let fold = initial === "blocked" ? 1 : 0;
  let signalAge = 0;
  let signal = initial === "thinking" ? 1 : 0;
  let age = initial === "done" ? SPIN_SECONDS : 0;

  return (ctx: CanvasRenderingContext2D, presence: AtomPresence, dt: number, still: boolean) => {
    if (presence !== state) {
      if (presence === "thinking") signalAge = 0;
      state = presence;
      age = 0;
    }
    const previousAge = age;
    if (!still) age += dt;
    else if (state === "done") age = SPIN_SECONDS;
    const target = still ? REST[state] : motionAt(state, age);
    const blend = still ? 1 : 1 - Math.exp(-18 * dt);
    let morphing = false;
    for (const key of keys) {
      pose[key] += (target[key] - pose[key]) * blend;
      if (Math.abs(target[key] - pose[key]) < 0.001) pose[key] = target[key];
      else morphing = true;
    }
    if (!still) {
      turn += dt * pose.speed;
      // Accumulate the arc so interrupting a spin leaves it at the angle already reached.
      if (state === "done") turn += completionTurn(age) - completionTurn(previousAge);
    }

    const blocked = state === "blocked";
    fold = still ? Number(blocked) : Math.max(0, Math.min(1, fold + (blocked ? dt : -dt) / 0.46));
    const thinking = state === "thinking";
    signal = still ? Number(thinking) : Math.max(0, Math.min(1, signal + (thinking ? dt : -dt) / 0.16));
    if (signal && !still) signalAge += dt;
    render(ctx, { ...pose, yaw: pose.yaw + (still ? start : turn) },
      fold * fold * (3 - 2 * fold), signal, still ? 0 : signalAge);
    if (still || (blocked && fold === 1)) return false;
    return state !== "done" || age < SPIN_SECONDS || morphing || fold > 0;
  };
}
