import type { AtomLook } from "./looks";

export type Point = readonly [number, number, number];
type Bond = readonly [number, number];

type Model = {
  color: string;
  points: readonly Point[];
  cores: readonly number[];
  bonds: readonly Bond[];
};

function ring(count: number, radius: number): Point[] {
  return Array.from({ length: count }, (_, i) => {
    const angle = 2 * Math.PI * i / count;
    return [radius * Math.cos(angle), radius * Math.sin(angle), 0];
  });
}

function star(color: string, directions: Point[]): Model {
  const tips: Point[] = directions.map(([x, y, z]) => {
    const scale = 2.6 / Math.hypot(x, y, z);
    return [x * scale, y * scale, z * scale];
  });
  return { color, points: [[0, 0, 0], ...tips], cores: [0], bonds: tips.map((_, i) => [0, i + 1]) };
}

const axes: Point[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

export const MODELS: Record<AtomLook, Model> = {
  carbon: star("#d4136f", [[1, 1, 1], [1, -1, -1], [-1, 1, -1], [-1, -1, 1]]),
  pair: { color: "#1964d6", points: [[-1.45, 0, 0], [1.45, 0, 0]], cores: [0], bonds: [[0, 1]] },
  elbow: star("#e45f12", [[1, .68, 0], [-1, .68, 0]]),
  tripod: star("#048969", ring(3, 1)),
  tee: star("#7e41cd", axes.slice(0, 3)),
  compass: star("#0786a5", axes.slice(0, 4)),
  spindle: star("#b52945", [...ring(3, 1), ...axes.slice(4)]),
  octa: star("#5358ca", axes),
  zigzag: { color: "#a47a0a", points: [[-2.65,-.65,0], [-1,1.05,.25], [.95,-.85,.1], [2.65,.85,-.2]],
    cores: [1, 2], bonds: [[0,1], [1,2], [2,3]] },
  delta: { color: "#b83186", points: ring(3, 2.1), cores: [0], bonds: [[0,1], [1,2], [2,0]] },
  halo: { color: "#5a850e", points: ring(6, 2.65), cores: [0,2,4], bonds: [[0,1], [1,2], [2,3], [3,4], [4,5], [5,0]] },
  twin: { color: "#bd441d", points: [[-1.05,0,0], [1.05,0,0], [-2.25,1.65,.45], [-2.25,-1.65,-.45], [2.25,1.65,-.45], [2.25,-1.65,.45]],
    cores: [0,1], bonds: [[0,1], [0,2], [0,3], [1,4], [1,5]] },
};
