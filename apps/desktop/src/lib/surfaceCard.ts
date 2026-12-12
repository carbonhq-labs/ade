import { verbSentence } from "@/lib/browserVerbs";
import type { SurfaceKind } from "@/lib/transcript";
import type { AgentEvent, CanvasLink, ToolResult } from "@/types/events";

export type SurfaceView = {
  kind: SurfaceKind;
  title: string;
  /// A call in the run is still waiting on its result.
  pending: boolean;
  /// The newest picture of the agent's tab, and the page it showed.
  frame: { path: string; url: string | null; title: string | null } | null;
  canvas: CanvasLink | null;
  /// The newest answered canvas command, as a time: the thumbnail's cache
  /// key, so each answer re-reads the picture. A count would repeat across
  /// cards, and a later card would draw an earlier card's read.
  revision: number;
  steps: number;
};

function text(input: unknown, key: string): string | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/// What a browser or canvas card draws for a run of calls: the newest step's
/// own description as the title, the newest picture any step left.
///
/// The description is the agent's sentence for the step (Claude Code writes
/// one on every `Bash`), which says what it is after; a harness that writes
/// none gets the verb, "Clicking", which at least says what it is doing.
export function surfaceView(kind: SurfaceKind, calls: AgentEvent[], results: Map<string, ToolResult>): SurfaceView {
  let pending = false;
  let frame: SurfaceView["frame"] = null;
  let canvas: CanvasLink | null = null;
  let revision = 0;
  for (const { payload, ts, seq } of calls) {
    if (payload.type !== "tool_call_started") continue;
    const result = results.get(payload.callId);
    if (!result) {
      pending = true;
      continue;
    }
    const surface = result.surface;
    if (surface?.kind === "browser" && surface.frame) {
      frame = { path: surface.frame, url: surface.url, title: surface.title };
    } else if (surface?.kind === "canvas") {
      canvas = surface.canvas;
      revision = Date.parse(ts) || seq;
    }
  }

  const last = calls.at(-1)?.payload;
  const input = last?.type === "tool_call_started" ? last.input : null;
  const command = text(input, "command") ?? "";
  const title =
    text(input, "description") ??
    (kind === "browser" ? verbSentence(command) : null) ??
    (kind === "browser" ? "Using the browser" : "Working on the canvas");

  return { kind, title, pending, frame, canvas, revision, steps: calls.length };
}
