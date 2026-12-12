import type { Document } from "../document";

/** One stop of an agent's cursor: the layer it visits, the skeletons that fill in when it leaves, and how long it stays. */
export type Visit = { id: string; reveal: string[]; dwell: number };

// A batch fills in over about this long however many layers it holds, so one layer is
// not a blink and a hundred are not a wait.
const BATCH = 1600;
const LONGEST = 420;
const SHORTEST = 40;

/**
 * What an agent's draft changed since the one before, in the newer one's paint order. Drafts are
 * parsed afresh on every read, so layers are compared by what they say, never by identity.
 */
export function draftChanges(before: Document, after: Document): { added: string[]; changed: string[] } {
  const old = new Map(before.elements.map((l) => [l.id, l]));
  const added: string[] = [],
    changed: string[] = [];
  for (const layer of after.elements) {
    const was = old.get(layer.id);
    if (!was) added.push(layer.id);
    else if (was !== layer && JSON.stringify(was) !== JSON.stringify(layer)) changed.push(layer.id);
  }
  return { added, changed };
}

/**
 * The order the cursor visits what a draft touched. A new layer fills in as the cursor leaves
 * it; a new frame waits for the last new layer inside it, so it is never shown finished around
 * skeletons. Past 60 layers the cursor visits only the outermost ones, each filling in whole.
 */
export function arrivalPlan(doc: Document, added: string[], changed: string[], pending: Visit[] = []): Visit[] {
  const parent = new Map(doc.elements.map((l) => [l.id, l.parent]));
  const fresh = new Set(added);
  for (const visit of pending) {
    for (const id of visit.reveal) if (parent.has(id)) fresh.add(id);
  }
  const touched = new Set([...added, ...changed]);
  const freshAncestors = (id: string) => {
    const out: string[] = [];
    for (let p = parent.get(id); p; p = parent.get(p)) if (fresh.has(p)) out.push(p);
    return out;
  };
  const waiting = new Map<string, number>();
  for (const id of fresh) for (const a of freshAncestors(id)) waiting.set(a, (waiting.get(a) ?? 0) + 1);
  const paintOrder = doc.elements
    .filter(({ id }) => touched.has(id) || (fresh.has(id) && !waiting.has(id)))
    .map((l) => l.id);
  const carried = pending.map((v) => v.id).filter((id) => parent.has(id) && !touched.has(id));
  let order = [...new Set([...carried, ...paintOrder])];
  const visits: Omit<Visit, "dwell">[] = [];

  if (order.length > 60) {
    const inside = new Map<string, string[]>();
    for (const id of fresh) {
      const top = freshAncestors(id).at(-1);
      if (!top) continue;
      const children = inside.get(top);
      if (children) children.push(id);
      else inside.set(top, [id]);
    }
    order = [...new Set(order.map((id) => freshAncestors(id).at(-1) ?? id))];
    for (const id of order) visits.push({ id, reveal: fresh.has(id) ? [id, ...(inside.get(id) ?? [])] : [] });
  } else {
    // Filling a layer in counts against every new frame around it, and a frame left waiting
    // on nothing fills in with it, which counts against the frames around that one in turn.
    const fill = (id: string, reveal: string[]) => {
      reveal.push(id);
      for (const a of freshAncestors(id)) {
        const left = waiting.get(a)! - 1;
        waiting.set(a, left);
        if (left === 0) fill(a, reveal);
      }
    };
    for (const id of order) {
      const reveal: string[] = [];
      if (fresh.has(id) && !waiting.has(id)) fill(id, reveal);
      visits.push({ id, reveal });
    }
  }
  const dwell = Math.max(SHORTEST, Math.min(LONGEST, BATCH / Math.max(1, visits.length)));
  return visits.map((v) => ({ ...v, dwell }));
}
