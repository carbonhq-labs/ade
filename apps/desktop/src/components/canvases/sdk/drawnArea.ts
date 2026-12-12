import type { Area } from "./paintBounds";

/**
 * The part of the page worth drawing after a camera move: `visible` plus half a screen past each
 * edge, kept or grown rather than replaced where replacing would unmount layers for nothing.
 * `zoomed` says the move changed the zoom; `settled` that the camera has since been still.
 */
export function nextArea(area: Area | null, visible: Area, { zoomed, settled }: { zoomed: boolean; settled: boolean }): Area {
  const w = visible.right - visible.left,
    h = visible.bottom - visible.top;
  const fresh = { left: visible.left - w / 2, top: visible.top - h / 2, right: visible.right + w / 2, bottom: visible.bottom + h / 2 };
  if (!area) return fresh;
  const covers = area.left <= visible.left && area.top <= visible.top && area.right >= visible.right && area.bottom >= visible.bottom;
  // Far larger than needed, as after zooming in from a fitted view: let go, or nothing is ever
  // culled. Not mid-zoom: unmounting thousands of layers took a frame of 100ms or more per zoom
  // step, for layers already off screen, so a zoom lets go once the camera is still (CBN-352).
  // A pan lets go at once, since a huge page drawn whole pans at a few frames a second.
  if (covers) return (settled || !zoomed) && (area.right - area.left > 3 * w || area.bottom - area.top > 3 * h) ? fresh : area;
  // A zoom keeps what it drew while it grows, so a fast out-and-in mounts each layer once. Not a
  // jump to a view elsewhere, such as a saved view on reopen or an agent's `view`: the box round
  // both would mount every layer between them, the freeze huge pages open at 100% to avoid.
  const overlaps = area.left < fresh.right && fresh.left < area.right && area.top < fresh.bottom && fresh.top < area.bottom;
  return zoomed && overlaps
    ? { left: Math.min(area.left, fresh.left), top: Math.min(area.top, fresh.top), right: Math.max(area.right, fresh.right), bottom: Math.max(area.bottom, fresh.bottom) }
    : fresh;
}
