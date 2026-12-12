import type { CanvasFile } from "@/lib/canvasFile";

/// What a browser or canvas card in the transcript opens when clicked.
export type SurfaceTarget =
  | { kind: "browser"; sessionId: string; url: string | null }
  | { kind: "canvas"; sessionId: string; canvas: CanvasFile };

type Opener = (target: SurfaceTarget) => void;

/// `App` installs the one opener, since showing the browser or a canvas beside
/// a conversation needs the dock it owns. A module slot for the reason
/// `setLinkOpener` is one: the card sits several components below anything
/// that knows the dock.
let opener: Opener | null = null;

export function setSurfaceOpener(fn: Opener | null) {
  opener = fn;
}

export function openSurface(target: SurfaceTarget) {
  opener?.(target);
}
