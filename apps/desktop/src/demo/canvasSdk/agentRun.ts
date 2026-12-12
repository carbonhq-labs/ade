import type { Document, Layer } from "@/components/canvases/document";
import type { CanvasSdkApi } from "@/components/canvases/sdk/parts";
import type { Disk } from "./check";
import { posterLayers } from "./poster";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let running = false;

/**
 * Rebuilds the Poster page the way an agent does: as a preview, one command at a time, then a
 * save. Each draft goes onto the demo's faked file and the real `CanvasSession` reads it, so the
 * skeletons, the cursor and the lock are the editor's own answer to a preview, not a script's.
 * One draft holds what one `carbon canvas preview layer …` would: the frame, then each of its
 * children with everything inside it. `pause` is the wait between commands, in ms.
 */
export async function agentBuildsPoster(api: CanvasSdkApi, disk: Disk, { pause = 900, page = "page-poster" } = {}) {
  if (running) return false;
  running = true;
  try {
    const layers = posterLayers(page);
    const [poster] = layers;
    const within = (root: Layer) => {
      const ids = new Set([root.id]);
      return layers.filter((l) => ids.has(l.id) || (l.parent && ids.has(l.parent) && ids.add(l.id)));
    };
    const commands = [[poster], ...layers.filter((l) => l.parent === poster.id).map(within)];
    const add = (group: Layer[]) => (d: Document): Document => ({ ...d, elements: [...d.elements, ...structuredClone(group)] });

    api.setPage(page);
    await disk.draft((d) => ({ ...d, elements: d.elements.filter((l) => l.page !== page) }));
    for (const [i, group] of commands.entries()) {
      await disk.draft(add(group));
      // Once the frame is on the page there is something to fit the view to.
      if (i === 0) requestAnimationFrame(() => api.fit());
      await sleep(pause);
    }
    await sleep(pause);
    await disk.commit();
    return true;
  } finally {
    running = false;
  }
}
