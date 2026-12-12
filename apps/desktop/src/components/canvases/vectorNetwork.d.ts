import type { Point, Subpath } from "./vectorPath";

/** How a vertex's two handles move together: not at all, kept opposite, or opposite and equal. */
export type Mirror = "none" | "angle" | "length";
export type Vertex = Point & { radius?: number; mirror?: Mirror };
/** A curve between two vertices; `ta` and `tb` are the control points beside `a` and `b`, null when straight there. */
export type Segment = { a: number; b: number; ta: Point | null; tb: Point | null };
/** A filled area: loops of `[segment, reversed]`, holes winding the other way. */
export type Region = { loops: [number, boolean][][] };
export type Network = { vertices: Vertex[]; segments: Segment[]; regions: Region[] };
/** As stored on `path.network`; `hash` names the `d` it produced. */
export type StoredNetwork = Network & { hash: string };
export type SegmentEnd = { s: number; end: "a" | "b" };

export function pathHash(d: string): string;
export function networkOf(path: { d: string; fillRule: "nonzero" | "evenodd"; network?: StoredNetwork }): Network;
export function pathFill(path: { d: string; fillRule: "nonzero" | "evenodd"; network?: StoredNetwork }): { d: string; rule: "nonzero" | "evenodd" };
export function fromPath(d: string): Network;
export function fromSubpaths(paths: Subpath[]): Network;
export function degrees(net: Network): number[];
export function incidence(net: Network): SegmentEnd[][];
export function toPath(net: Network): { d: string; fill: string };
export function stored(net: Network): { d: string; network: StoredNetwork };
export function transformNetwork<N extends Network>(net: N, matrix: [number, number, number, number, number, number]): N;
export function pointOn(net: Network, s: number, t: number): Point;
export function flatten(net: Network, s: number, steps?: number): (Point & { t: number })[];
export function nearest(net: Network, s: number, p: Point): { t: number; dist: number };
export function splitSegment(net: Network, s: number, t: number): number;
export function removeSegments(net: Network, ids: Iterable<number>): void;
export function deleteVertices(net: Network, ids: Iterable<number>, segments?: Iterable<number>): void;
export function healVertices(net: Network, ids: Iterable<number>): void;
export function cutSegment(net: Network, s: number, t: number): [number, number];
export function detachVertex(net: Network, v: number): number[];
export function translateVertices(net: Network, ids: Set<number>, delta: Point): void;
export function mirrorOf(net: Network, v: number): Mirror;
export function setHandle(net: Network, s: number, end: "a" | "b", dest: Point, free?: boolean): void;
export function setMirror(net: Network, v: number, mode: Mirror): void;
export function toggleSmooth(net: Network, v: number): void;
export function bend(net: Network, s: number, t: number, target: Point): void;
export function pullHandles(net: Network, v: number, target: Point): void;
export function segmentsAlong(net: Network, line: Point[], tolerance: number): Set<number>;
export function planarize(net: Network): Network;
export function faces(net: Network): { loop: [number, boolean][]; polygon: Point[]; area: number; holes: unknown[] }[];
export function regionAt(net: Network, p: Point): string | null;
export function paintAt(net: Network, p: Point, rule?: "nonzero" | "evenodd"): Network | null;
export function hasNetwork(path: { d: string; network?: StoredNetwork }): boolean;
