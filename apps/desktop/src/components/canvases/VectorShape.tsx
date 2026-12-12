import { useId } from "react";
import { degrees, layerAppearance, percent, resolve, vectorShadowFilter, type Effect, type Layer, type Token } from "./document";
import { pathFill } from "./vectorNetwork";

function Fill({ layer, effect, tokens }: { layer: Layer; effect: Effect; tokens: Token[] }) {
  const id = useId();
  const path = layer.path!;
  const { width, height } = path;
  const { d, rule: fillRule } = pathFill(path);
  const f = Object.fromEntries(Object.entries(effect.fields).map(([k, v]) => [k, resolve(v, tokens)]));
  const opacity = percent(f.opacity || "100%");
  if (f.type === "Conic") {
    const { background } = layerAppearance({ ...layer, kind: "Rectangle", style: {}, effects: [effect] }, tokens);
    return <>
      <defs><clipPath id={id}><path d={d} clipRule={fillRule} /></clipPath></defs>
      <foreignObject width={width} height={height} clipPath={`url(#${id})`} pointerEvents="none">
        <div style={{ width: "100%", height: "100%", background }} />
      </foreignObject>
      <path data-vfill="" d={d} fill="transparent" fillRule={fillRule} pointerEvents="fill" />
    </>;
  }
  let paint = f.color;
  let definition;
  if (f.type === "Image") {
    if (!f.image?.startsWith("data:image/")) return null;
    definition = <pattern id={id} patternUnits="userSpaceOnUse" width={width} height={height}>
      {f.fit === "auto"
        ? <image href={f.image} x={width / 2} y={height / 2} style={{ transformBox: "fill-box", transform: "translate(-50%, -50%)" }} />
        : <image href={f.image} width={width} height={height}
          preserveAspectRatio={f.fit === "100% 100%" ? "none" : f.fit === "contain" ? "xMidYMid meet" : "xMidYMid slice"} />}
    </pattern>;
  } else if (f.type === "Linear" || f.type === "Radial") {
    const stops = <>
      <stop offset={f.startAt || "0%"} stopColor={f.color} />
      {effect.stops?.map(s => <stop key={s.id} offset={s.at} stopColor={resolve(s.color, tokens)} />)}
      <stop offset={f.endAt || "100%"} stopColor={f.end} />
    </>;
    if (f.type === "Radial") definition = <radialGradient id={id}>{stops}</radialGradient>;
    else {
      const angle = degrees(f.angle) * Math.PI / 180;
      const dx = Math.sin(angle), dy = -Math.cos(angle);
      const length = Math.abs(dx) * width + Math.abs(dy) * height;
      definition = <linearGradient id={id} gradientUnits="userSpaceOnUse"
        x1={(width - length * dx) / 2} y1={(height - length * dy) / 2}
        x2={(width + length * dx) / 2} y2={(height + length * dy) / 2}>{stops}</linearGradient>;
    }
  }
  if (definition) paint = `url(#${id})`;
  return <>
    {definition && <defs>{definition}</defs>}
    <path data-vfill="" d={d} fill={paint} fillOpacity={opacity} fillRule={fillRule} pointerEvents="visiblePainted" />
  </>;
}

export function VectorShape({ layer, tokens, zoom, className }: { layer: Layer; tokens: Token[]; zoom?: number; className?: string }) {
  const path = layer.path!;
  const fills = layer.effects.filter(e => e.enabled && e.kind === "Fill");
  const strokes = layer.effects.filter(e => e.enabled && e.kind === "Stroke").reverse().map(e => ({
    id: e.id, color: resolve(e.fields.color, tokens), width: resolve(e.fields.width, tokens),
    cap: resolve(e.fields.cap, tokens), join: resolve(e.fields.join, tokens), dash: resolve(e.fields.dash, tokens),
  }));
  const open = strokes.some(s => parseFloat(s.width) > 0 && (!zoom || parseFloat(s.width) * zoom < 6))
    ? path.d.match(/M[^M]*/g)?.filter(p => !p.includes("Z")).join(" ") : "";
  return (
    <svg className={className} width="100%" height="100%" viewBox={`0 0 ${path.width} ${path.height}`}
      preserveAspectRatio="none" overflow="visible" style={{ display: "block", filter: vectorShadowFilter(layer, tokens) }}>
      {fills.reverse().map(effect => <Fill key={effect.id} layer={layer} effect={effect} tokens={tokens} />)}
      {strokes.map(s => <path key={s.id} d={path.d} fill="none" stroke={s.color} strokeWidth={s.width}
        strokeLinecap={s.cap as "butt" | "round" | "square"} strokeLinejoin={s.join as "miter" | "round" | "bevel"}
        strokeDasharray={s.dash || undefined} pointerEvents="visiblePainted" />)}
      {open && <path data-vhit="" d={open} fill="none" stroke="transparent" strokeWidth={zoom ? 6 / zoom : 6}
        vectorEffect={zoom ? undefined : "non-scaling-stroke"} pointerEvents="stroke" />}
    </svg>
  );
}
