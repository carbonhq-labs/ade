export type Point = { x: number; y: number };
export type PathPoint = Point & { in: Point | null; out: Point | null };
export type Subpath = { closed: boolean; points: PathPoint[] };
/** `network`, when its hash matches `d`, is the vector network `d` was generated from; see vectorNetwork.js. */
export type VectorPath = { d: string; width: number; height: number; fillRule: "nonzero" | "evenodd"; network?: import("./vectorNetwork").StoredNetwork };
export function normalizePath(d: string): string;
export function parsePath(d: string): Subpath[];
export function serializePath(paths: Subpath[]): string;
export function pathBounds(d: string): { x: number; y: number; w: number; h: number };
export function transformPath(d: string, matrix: [number, number, number, number, number, number]): string;
export function rebasePath(d: string): { d: string; x: number; y: number; width: number; height: number };
export function resizePath(path: VectorPath, width: number, height: number): VectorPath;
