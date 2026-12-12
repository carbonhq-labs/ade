// Chromium prints a blurred box-shadow as a fill seen through a luminosity soft mask, and PDFKit
// (Preview, Quick Look) drops most of that mask: the fill shows as a grey box. A blurred element
// prints as an image carrying its own alpha, which PDFKit keeps, so a PDF redraws the outer shadows
// of any layer with a blurred one as elements behind it. Text and shapes stay vector.

export type Shadow = { color: string; x: number; y: number; blur: number; spread: number; inset: boolean };
type Corner = [number, number];

const pattern = /^(.+?)\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px(\s+inset)?$/;

/** Parses a computed `box-shadow` list, which Chromium writes as color, four lengths, then `inset`. */
export function parseShadows(value: string): (Shadow | string)[] {
  if (!value || value === "none") return [];
  const parts: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "(") depth++;
    else if (value[i] === ")") depth--;
    else if (value[i] === "," && !depth) { parts.push(value.slice(start, i).trim()); start = i + 1; }
  }
  parts.push(value.slice(start).trim());
  return parts.map(part => {
    const m = pattern.exec(part);
    return m ? { color: m[1], x: +m[2], y: +m[3], blur: +m[4], spread: +m[5], inset: !!m[6] } : part;
  });
}

function shadowCss({ color, x, y, blur, spread, inset }: Shadow) {
  return `${color} ${x}px ${y}px ${blur}px ${spread}px${inset ? " inset" : ""}`;
}

/** Resolves a computed corner radius against the box, then shrinks all four as CSS does when they overlap. */
export function cornerRadii(values: string[], width: number, height: number): Corner[] {
  const corners = values.map(value => {
    const [h, v = h] = value.split(/\s+/);
    const px = (s: string, side: number) => (s.endsWith("%") ? (parseFloat(s) / 100) * side : parseFloat(s) || 0);
    return [px(h, width), px(v, height)] as Corner;
  });
  const [tl, tr, br, bl] = corners;
  const fit = Math.min(1, ...[[width, tl[0] + tr[0]], [width, bl[0] + br[0]], [height, tl[1] + bl[1]], [height, tr[1] + br[1]]]
    .filter(([, sum]) => sum > 0).map(([side, sum]) => side / sum));
  return corners.map(([h, v]) => [h * fit, v * fit]);
}

function roundedRect(x: number, y: number, w: number, h: number, [tl, tr, br, bl]: Corner[]) {
  return `M${x + tl[0]} ${y}H${x + w - tr[0]}A${tr[0]} ${tr[1]} 0 0 1 ${x + w} ${y + tr[1]}` +
    `V${y + h - br[1]}A${br[0]} ${br[1]} 0 0 1 ${x + w - br[0]} ${y + h}` +
    `H${x + bl[0]}A${bl[0]} ${bl[1]} 0 0 1 ${x} ${y + h - bl[1]}` +
    `V${y + tl[1]}A${tl[0]} ${tl[1]} 0 0 1 ${x + tl[0]} ${y}Z`;
}

function transformed(style: CSSStyleDeclaration) {
  return style.transform !== "none" || style.rotate !== "none" || style.scale !== "none" || style.translate !== "none";
}

/**
 * Replaces the outer box-shadows of every layer under `root` that has a blurred one with elements
 * painted just behind the layer, grouped so the layer's opacity and blend mode apply once, as CSS does.
 */
export function redrawShadows(root: HTMLElement) {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[data-layer]"))) {
    const parent = el.parentElement;
    const style = getComputedStyle(el);
    // No client rects means display:none on the layer or an ancestor; the replacement would draw anyway.
    if (!parent || !el.getClientRects().length || style.visibility !== "visible" || parseFloat(style.opacity) === 0) continue;
    const shadows = parseShadows(style.boxShadow);
    const outer = shadows.filter((s): s is Shadow => typeof s !== "string" && !s.inset);
    // Every outer shadow moves, sharp ones too, or a sharp one left on the layer paints over a blurred
    // one listed before it.
    if (!outer.some(s => s.blur > 0)) continue;
    const width = parseFloat(style.width), height = parseFloat(style.height);
    // Measured from layout so a fractional position survives; a transform in the chain makes the
    // rectangles disagree with layout, so that case falls back to whole-pixel offsets.
    let left = el.offsetLeft, top = el.offsetTop;
    let chain = false;
    for (let node: HTMLElement | null = el; node && node !== root; node = node.parentElement)
      if (transformed(getComputedStyle(node))) chain = true;
    if (!chain) {
      const box = el.getBoundingClientRect(), frame = parent.getBoundingClientRect();
      left = box.left - frame.left - parent.clientLeft;
      top = box.top - frame.top - parent.clientTop;
    }
    const radii = cornerRadii(
      [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius],
      width, height);
    el.style.boxShadow = shadows.filter(s => !outer.includes(s as Shadow))
      .map(s => (typeof s === "string" ? s : shadowCss(s))).join(", ") || "none";
    // An outer shadow never reaches under its layer's border box, so a group beside the layer composites
    // like one holding both.
    const group = document.createElement("div");
    Object.assign(group.style, {
      position: "absolute", left: left + "px", top: top + "px", width: width + "px", height: height + "px",
      boxSizing: "border-box", margin: "0", pointerEvents: "none",
      transformOrigin: style.transformOrigin, rotate: style.rotate, scale: style.scale, translate: style.translate,
      transform: style.transform, opacity: style.opacity, mixBlendMode: style.mixBlendMode,
      // A direct export hides the layer's ancestors and shows the layer itself, so the group follows
      // the layer rather than inheriting from the parent they share.
      visibility: style.visibility,
    });
    // CSS paints the first shadow on top, so it is appended last.
    for (const { color, x, y, blur, spread } of [...outer].reverse()) {
      const w = Math.max(0, width + 2 * spread), h = Math.max(0, height + 2 * spread);
      const grown = radii.map(([rh, rv]) => [rh > 0 ? Math.max(0, rh + spread) : 0, rv > 0 ? Math.max(0, rv + spread) : 0] as Corner);
      // An outer shadow never shows inside its layer's border box, even where the layer is see-through.
      const reach = 2 * blur + Math.abs(spread) + Math.abs(x) + Math.abs(y);
      const hole = roundedRect(spread - x, spread - y, width, height, radii);
      const clip = `M${-reach} ${-reach}H${w + reach}V${h + reach}H${-reach}Z${hole}`;
      const div = document.createElement("div");
      Object.assign(div.style, {
        position: "absolute", left: -spread + "px", top: -spread + "px", width: w + "px", height: h + "px",
        boxSizing: "border-box", margin: "0", background: color,
        borderRadius: grown.map(([rh]) => rh + "px").join(" ") + " / " + grown.map(([, rv]) => rv + "px").join(" "),
        filter: blur > 0 ? `blur(${blur / 2}px)` : "none", clipPath: `path(evenodd, "${clip}")`,
        transform: `translate(${x}px, ${y}px)`,
      });
      group.append(div);
    }
    el.before(group);
  }
}
