import { useMemo, useState } from "react";
import { Field } from "./EditorControls";
import { PaintRow, alphaOf, withAlpha } from "./PaintRow";
import type { Change } from "./CanvasTheme";
import type { PageLayers } from "./pageLayers";
import type { Document, Layer } from "./document";

import { selectionPaint, replacePaint } from "./selectionPaint";

const SHOWN = 5;

/**
 * Every visible color under the selection, one row per color however it is spelled.
 * Hidden for a single leaf with one color, where it would repeat Fill.
 */
export function SelectionColors({
  tree,
  doc,
  layer,
  change,
}: {
  tree: PageLayers;
  doc: Document;
  layer: Layer | Layer[];
  change: Change;
}) {
  const [all, setAll] = useState(false);
  const { ids, entries } = useMemo(() => {
    return selectionPaint(tree.children, layer);
  }, [tree, layer]);
  const parent = Array.isArray(layer) || !!tree.children.get(layer.id)?.length;
  if (!entries.length || (!parent && entries.length < 2)) return null;

  const replace = (raws: Set<string>, next: string) =>
    change((d) => replacePaint(d, ids, raws, next));

  const shown = all ? entries : entries.slice(0, SHOWN);
  return (
    <section className="ce-section cia-section">
      <div className="ce-heading cia-heading">
        <h3>Selection colors</h3>
      </div>
      <div className="cia-list">
        {shown.map((entry, i) => {
          const bound = entry.value.startsWith("@");
          return (
            <PaintRow
              // Index, not color: the key would change on every picker step and close the popover.
              key={i}
              label={"Selection color " + (i + 1)}
              title="Selection color"
              color={entry.value}
              tokens={doc.tokens}
              opacity={alphaOf(entry.value, doc.tokens)}
              opacityBound={bound}
              onColor={(next) => replace(entry.raws, next)}
              onOpacity={
                bound
                  ? undefined
                  : (n) => {
                      const next = withAlpha(entry.value, doc.tokens, n);
                      if (next) replace(entry.raws, next);
                    }
              }
              details={
                <>
                  <Field
                    label="Color"
                    value={entry.value}
                    kinds={["Color"]}
                    tokens={doc.tokens}
                    valid={(v) => CSS.supports("color", v)}
                    onChange={(next) => replace(entry.raws, next)}
                  />
                  <p className="cia-note">
                    Used {entry.uses} {entry.uses === 1 ? "time" : "times"} in this selection.
                  </p>
                </>
              }
            />
          );
        })}
      </div>
      {entries.length > SHOWN && (
        <button type="button" className="cia-more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `See all ${entries.length} colors`}
        </button>
      )}
    </section>
  );
}
