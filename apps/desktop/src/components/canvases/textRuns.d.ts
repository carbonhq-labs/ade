import type { Layer, TextRun } from "./document";
export function segments(
  layer: Layer,
): (Omit<TextRun, "style"> & {
  text: string;
  style?: Record<string, string>;
})[];
export function styleRange(
  layer: Layer,
  start: number,
  end: number,
  style: Record<string, string>,
): TextRun[];
export function validRuns(text: string, runs: unknown): boolean;
export function editText(layer: Layer, text: string, caret: number, selection?: {start: number; end: number}): Layer;
export function spanStyle(
  style?: Record<string, string>,
): Record<string, string> | undefined;
