import { changeShapeCount } from "./shapeTools";
import { blendModes, filterDefaults, pixels, resolve, validDash, type Effect, type Document, type Layer, type TokenKind, usesFlow } from "./document";
import { Choice, Field } from "./EditorControls";
import type { Change } from "./CanvasTheme";
import type { PageLayers } from "./pageLayers";
import { editLayers } from "./layerEdit";
import { fillTypes, filterUnit, percentValue, strokeStyles } from "./effectOrder";
import { SelectionColors } from "./SelectionColors";

export const countLabel = (kind: "Polygon" | "Star") => (kind === "Star" ? "Points" : "Sides");

function commonValue(layers: Layer[], read: (layer: Layer) => string) {
  const first = read(layers[0]);
  return layers.every(layer => read(layer) === first) ? first : undefined;
}

/** Several selected layers, mixed values marked. The host draws the heading with the count and its actions. */
export function MultiLayerInspector({ doc, layers, ids, tree, change }: {
  doc: Document; layers: Layer[]; ids: ReadonlySet<string>; tree: PageLayers; change: Change;
}) {
  const update = (apply: (layer: Layer) => Layer) => change(d => editLayers(d, ids, apply));
  const vectors = layers.some(l => l.path);
  const corners = ["TopLeft", "TopRight", "BottomLeft", "BottomRight"].map(side => "border" + side + "Radius");
  const style = (key: string, label: string, kinds: TokenKind[] = [], unit = "", fallback = "") => {
    const dimension = key === "width" || key === "height";
    const value = commonValue(layers, l => l.style[key] ?? fallback);
    const mixedCorners = key === "borderRadius" && layers.some(l => corners.some(k => k in l.style && l.style[k] !== value));
    function setStyle(l: Layer, v: string) {
      const style = { ...l.style, [key]: v };
      if (key === "borderRadius") for (const corner of corners) delete style[corner];
      return { ...l, style };
    }
    const keys = key === "borderRadius" ? [key, ...corners] : [key];
    const mixedBinding = (mixedCorners || value === undefined) && layers.some(l => keys.some(k => l.style[k]?.startsWith("@")));
    return <Field key={key} label={label} value={mixedCorners ? "" : value ?? ""}
      placeholder={mixedCorners || value === undefined ? "Mixed" : undefined} kinds={kinds} tokens={doc.tokens} unit={unit}
      valid={v => dimension && vectors ? pixels(v) > 0 : CSS.supports(key.replace(/[A-Z]/g, c => "-" + c.toLowerCase()), v)}
      onChange={v => update(l => setStyle(l, v))}
      onDetachMixed={mixedBinding ? () => update(l => {
        const style = { ...l.style };
        for (const k of keys) if (style[k]?.startsWith("@")) style[k] = resolve(style[k], doc.tokens);
        return { ...l, style };
      }) : undefined} />;
  };
  const choice = (key: string, label: string, options: string[]) => {
    const value = commonValue(layers, l => l.style[key] ?? options[0]);
    return <Choice label={label} value={value ?? ""} options={options} mixed={value === undefined}
      onChange={v => update(l => ({ ...l, style: { ...l.style, [key]: v } }))} />;
  };
  function effectControls(effect: Effect, index: number) {
    const active = (l: Layer) => l.effects.filter(e => e.enabled && e.kind === effect.kind);
    const slot = active(layers[0]).findIndex(e => e.id === effect.id);
    if (slot < 0 || !layers.every(l => active(l)[slot])) return;
    const effects = layers.map(l => active(l)[slot]);
    const targets = new Map(layers.map((l, i) => [l.id, effects[i].id]));
    function modify(transform: (e: Effect) => Effect) {
      update(l => ({ ...l, effects: l.effects.map(e => e.id === targets.get(l.id) ? transform(e) : e) }));
    }
    const patch = (fields: Record<string, string>) => modify(e => ({ ...e, fields: { ...e.fields, ...fields } }));
    const effectChoice = (key: string, label: string, options: string[], fallback: string,
      apply = (v: string) => patch({ [key]: v })) => {
      const first = effects[0].fields[key] ?? fallback;
      const mixed = effects.some(e => (e.fields[key] ?? fallback) !== first);
      return <Choice label={label} value={mixed ? "" : first} options={options} mixed={mixed} onChange={apply} />;
    };
    function sharedField(label: string, read: (e: Effect) => string | undefined, write: (e: Effect, v: string) => Effect,
      kinds: TokenKind[], unit: string, valid: (v: string) => boolean, allowEmpty = false) {
      const values = effects.map(read);
      if (values.some(v => v === undefined)) return;
      const mixed = values.some(v => v !== values[0]);
      const mixedBinding = mixed && kinds.length > 0 && values.some(v => v?.startsWith("@"));
      return <Field label={label} value={mixed ? "" : values[0] ?? ""} placeholder={mixed ? "Mixed" : undefined}
        kinds={kinds} tokens={doc.tokens} unit={unit} allowEmpty={allowEmpty} valid={valid}
        onDetachMixed={mixedBinding ? () => modify(e => {
          const raw = read(e);
          return raw?.startsWith("@") ? write(e, resolve(raw, doc.tokens)) : e;
        }) : undefined}
        onChange={v => modify(e => write(e, v))} />;
    }
    const field = (key: string, label: string, css: string, kinds: TokenKind[] = [], unit = "", fallback?: string) =>
      sharedField(label, e => e.fields[key] ?? fallback, (e, v) => ({ ...e, fields: { ...e.fields, [key]: v } }), kinds, unit, v => {
        if (key === "dash") return validDash(v);
        if (key === "startAt" || key === "endAt") return percentValue.test(v);
        if (key === "width" && effect.kind === "Stroke") return Number.isFinite(pixels(v));
        if (key === "amount") return effects.every(e => CSS.supports("filter", e.fields.type + "(" + v + ")"));
        return CSS.supports(css, v);
      }, key === "dash");
    function stopField(i: number, key: "at" | "color") {
      const color = key === "color";
      return sharedField(`Stop ${i + 1} ${color ? "color" : "position"}`, e => e.stops?.[i]?.[key], (e, v) => {
        const stops = e.stops?.map((stop, j) => i === j ? { ...stop, [key]: v } : stop);
        if (!color) stops?.sort((a, b) => parseFloat(a.at) - parseFloat(b.at));
        return { ...e, stops };
      }, color ? ["Color"] : [], color ? "" : "%", v => color ? CSS.supports("color", v) : percentValue.test(v));
    }
    const fill = effect.kind === "Fill";
    const filter = effect.kind === "Filter" || effect.kind === "Backdrop filter";
    const gradients = fill && effects.every(e => ["Linear", "Radial", "Conic"].includes(e.fields.type));
    const filterType = effects.every(e => e.fields.type === effect.fields.type) ? effect.fields.type : undefined;
    return <section className="ce-section" key={index}>
      <h3>{effect.kind}{active(layers[0]).length > 1 ? " " + (slot + 1) : ""}</h3>
      {fill && effectChoice("type", "Fill type", fillTypes, "Solid")}
      {(!fill || effects.every(e => e.fields.type !== "Image")) && field("color", effect.kind + " color", "color", ["Color"])}
      {fill && field("opacity", "Fill opacity", "opacity", ["Opacity"], "%", "100%")}
      {gradients && <>
        {field("end", "End color", "color", ["Color"])}
        {field("startAt", "Start position", "width", [], "%", "0%")}
        {effect.stops?.map((stop, i) => effects.every(e => e.stops?.[i]) && <div className="ce-grid" key={stop.id}>
          {stopField(i, "color")}{stopField(i, "at")}
        </div>)}
        {field("endAt", "End position", "width", [], "%", "100%")}
        {effects.every(e => e.fields.type !== "Radial") && field("angle", "Angle", "rotate", [], "deg")}
      </>}
      {fill && effects.every(e => e.fields.type === "Image") && effectChoice("fit", "Image size", ["cover", "contain", "100% 100%", "auto"], "cover")}
      {field("width", effect.kind + " width", "border-width", [], "px")}
      {effect.kind === "Stroke" && <>
        {effectChoice("cap", "Cap", ["butt", "round", "square"], "butt")}
        {effectChoice("join", "Join", ["miter", "round", "bevel"], "miter")}
        {field("dash", "Dash", "stroke-dasharray")}
      </>}
      {(effect.kind === "Outline" || effect.kind === "Border") && effectChoice("style", "Style",
        strokeStyles, "solid")}
      {effect.kind === "Border" && effectChoice("sides", "Sides", ["All", "Top", "Right", "Bottom", "Left"], "All")}
      {effect.kind === "Outline" && field("offset", "Outline offset", "outline-offset", [], "px")}
      {filter && <>
        {effectChoice("type", "Filter", Object.keys(filterDefaults), "blur", type => patch({ type, amount: filterDefaults[type] }))}
        {filterType && field("amount", "Amount", "filter", [], filterUnit(filterType))}
      </>}
      {(effect.kind === "Shadow" || effect.kind === "Inner shadow") && <div className="ce-grid">
        {field("x", "Shadow X", "left", [], "px")}{field("y", "Shadow Y", "top", [], "px")}
        {field("blur", "Blur", "width", [], "px")}{!vectors && field("spread", "Spread", "left", [], "px")}
      </div>}
    </section>;
  }
  const shape = layers[0].shape?.kind;
  return <>
    <section className="ce-section">
      <h3>Layout</h3>
      <div className="ce-grid">
        {layers.every(l => !l.parent || !usesFlow(tree.byId.get(l.parent))) && (["x", "y"] as const).map(axis => {
          const value = commonValue(layers, l => String(l[axis]));
          return <Field key={axis} label={axis.toUpperCase()} value={value ?? ""} placeholder="Mixed"
            valid={v => Number.isFinite(Number(v))} onChange={v => update(l => ({ ...l, [axis]: Number(v) }))} />;
        })}
        {style("width", "Width", vectors ? [] : ["Container", "Spacing", "Breakpoint"], "px")}
        {style("height", "Height", vectors ? [] : ["Container", "Spacing"], "px")}
        {style("rotate", "Rotation", [], "deg", "0deg")}
      </div>
      {layers.every(l => l.kind === "Frame") && choice("overflow", "Overflow", ["hidden", "visible", "clip", "auto", "scroll"])}
      {layers.every(l => usesFlow(l)) && <>
        {style("gap", "Gap", ["Spacing"], "px")}
        {style("padding", "Padding", ["Spacing"], "px")}
      </>}
    </section>
    <section className="ce-section">
      <h3>Appearance</h3>
      {style("opacity", "Opacity", ["Opacity"], "%", "100%")}
      {!vectors && style("borderRadius", "Corner radius", ["Radius"], "px", "0px")}
      {choice("mixBlendMode", "Blend mode", blendModes)}
      {shape && layers.every(l => l.shape?.kind === shape) && <Field label={countLabel(shape)}
        value={commonValue(layers, l => String(l.shape!.count)) ?? ""} placeholder="Mixed"
        valid={v => /^\d+$/.test(v) && +v >= 3 && +v <= 1024} onChange={v => update(l => changeShapeCount(l, +v))} />}
    </section>
    {layers.every(l => l.kind === "Text") && <section className="ce-section"><h3>Typography</h3>
      {style("fontFamily", "Family", ["Font family"])}
      <div className="ce-grid">
        {style("fontSize", "Size", ["Font size"], "px")}
        {style("fontWeight", "Weight", ["Font weight"])}
        {style("lineHeight", "Line height", ["Line height"])}
        {style("letterSpacing", "Tracking", ["Letter spacing"], "px")}
      </div>
      {choice("textAlign", "Align", ["left", "center", "right", "justify"])}
      {choice("fontStyle", "Style", ["normal", "italic", "oblique"])}
      {choice("textDecoration", "Decoration", ["none", "underline", "line-through", "overline"])}
      {choice("textTransform", "Case", ["none", "uppercase", "lowercase", "capitalize"])}
    </section>}
    {layers[0].effects.map(effectControls)}
    <SelectionColors layer={layers} tree={tree} doc={doc} change={change} />
  </>;
}
