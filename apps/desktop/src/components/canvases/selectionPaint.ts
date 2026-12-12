import { colorKey } from "./paintColor";
import type { Document, Layer, Effect } from "./document";

function paintKeys(effect: Effect) {
  if (!effect.enabled || !effect.fields.color) return [];
  if (effect.kind !== "Fill" || effect.fields.type === "Solid") return ["color"];
  if (effect.fields.type === "Image") return [];
  return ["color", "end"];
}

type Entry = { key: string; value: string; raws: Set<string>; uses: number };

export function selectionPaint(children: Pick<ReadonlyMap<string, Layer[]>, "get">, layer: Layer | Layer[]) {
  const ids = new Set<string>();
  const byKey = new Map<string, Entry>();
  const note = (raw: string) => {
    const key = raw.startsWith("@") ? raw : colorKey(raw);
    const entry = byKey.get(key) ?? { key, value: raw, raws: new Set(), uses: 0 };
    entry.raws.add(raw);
    entry.uses++;
    byKey.set(key, entry);
  };
  const pending = Array.isArray(layer) ? [...layer].reverse() : [layer];
  while (pending.length) {
    const item = pending.pop()!;
    if (ids.has(item.id)) continue;
    ids.add(item.id);
    for (const child of children.get(item.id) ?? []) pending.push(child);
    for (const e of item.effects) {
      const keys = paintKeys(e);
      for (const key of keys) if (e.fields[key]) note(e.fields[key]);
      if (keys.includes("end")) e.stops?.forEach((s) => note(s.color));
    }
  }
  // A stable sort keeps first-seen order among ties, so rows hold still while one is edited.
  return { ids, entries: Array.from(byKey.values()).sort((a, b) => b.uses - a.uses) };
}

export function replacePaint(d: Document, ids: Set<string>, raws: Set<string>, next: string): Document {
  return {
    ...d,
    elements: d.elements.map((l) =>
      !ids.has(l.id)
        ? l
        : {
            ...l,
            effects: l.effects.map((e) => {
              const keys = paintKeys(e);
              if (!keys.length) return e;
              const fields = { ...e.fields };
              for (const key of keys) if (raws.has(fields[key])) fields[key] = next;
              return {
                ...e,
                fields,
                stops: keys.includes("end")
                  ? e.stops?.map((s) => (raws.has(s.color) ? { ...s, color: next } : s))
                  : e.stops,
              };
            }),
          },
    ),
  };
}
