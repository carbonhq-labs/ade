import { useState } from "react";
import type { Change } from "./CanvasTheme";
import type { Document, Layer, TokenKind } from "./document";
import { Choice, Field } from "./EditorControls";
import { editLayer } from "./layerEdit";
import { editText, styleRange } from "./textRuns.js";

/** Keys a selection in the text box styles alone; the rest always style the whole layer. */
const rangeKeys = ["color", "fontSize", "fontWeight"];

/**
 * A text layer's content and type. Selecting part of the text in the box narrows colour, size
 * and weight to that range, as styled runs; everything else styles the layer. Shared by both
 * canvas editors.
 */
export function TypographySection({ layer, doc, change }: { layer: Layer; doc: Document; change: Change }) {
  const [selection, setSelection] = useState<{ id: string; text: string; start: number; end: number }>();
  const update = (fn: (l: Layer) => Layer) => change((d) => editLayer(d, layer, fn));
  // A selection made before the text changed no longer names the same characters.
  const range = selection?.id === layer.id && selection.text === layer.text && selection.start < selection.end ? selection : undefined;
  const selectedStyle = range ? layer.runs?.find((r) => r.start <= range.start && r.end > range.start)?.style : undefined;
  const rangeFor = (key: string) => (rangeKeys.includes(key) ? range : undefined);
  const style = (key: string, value: string) => {
    const target = rangeFor(key);
    update((l) => (target ? { ...l, runs: styleRange(l, target.start, target.end, { [key]: value }) } : { ...l, style: { ...l.style, [key]: value } }));
  };
  const field = (key: string, label: string, kinds: TokenKind[] = [], unit = "") => (
    <Field
      key={key}
      label={label}
      value={(rangeFor(key) ? selectedStyle?.[key] : undefined) ?? layer.style[key] ?? ""}
      tokens={rangeFor(key) ? [] : doc.tokens}
      kinds={kinds}
      unit={unit}
      valid={(v) => CSS.supports(key.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()), v)}
      onChange={(v) => style(key, v)}
    />
  );
  const choice = (key: string, label: string, options: string[]) => (
    <Choice label={label} value={layer.style[key] ?? options[0]} options={options} onChange={(v) => style(key, v)} />
  );
  return (
    <section className="ce-section">
      <h3>Typography</h3>
      <textarea
        aria-label="Text content"
        value={layer.text}
        onSelect={(e) => {
          const { selectionStart: start, selectionEnd: end } = e.currentTarget;
          setSelection({ id: layer.id, text: layer.text, start, end });
        }}
        onChange={(e) => {
          const { value, selectionEnd: caret } = e.currentTarget;
          update((l) => editText(l, value, caret, range));
        }}
      />
      {range && (
        <Field
          label="Selection color"
          kinds={["Color"]}
          value={selectedStyle?.color ?? ""}
          valid={(v) => CSS.supports("color", v)}
          onChange={(v) => style("color", v)}
        />
      )}
      {field("fontFamily", "Family", ["Font family"])}
      <div className="ce-grid">
        {field("fontSize", "Size", ["Font size"], "px")}
        {field("fontWeight", "Weight", ["Font weight"])}
        {field("lineHeight", "Line height", ["Line height"])}
        {field("letterSpacing", "Tracking", ["Letter spacing"], "px")}
      </div>
      {choice("textAlign", "Align", ["left", "center", "right", "justify"])}
      {choice("fontStyle", "Style", ["normal", "italic", "oblique"])}
      {choice("textDecoration", "Decoration", ["none", "underline", "line-through", "overline"])}
      {choice("textTransform", "Case", ["none", "uppercase", "lowercase", "capitalize"])}
    </section>
  );
}
