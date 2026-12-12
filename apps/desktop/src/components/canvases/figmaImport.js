import { newEffect, newLayer, uid } from "./model.js";
import { normalizePath, rebasePath } from "./vectorPath.js";

const px = (value) => (value ?? 0) + "px";
const channel = (value) =>
  Math.round(Math.max(0, Math.min(1, value)) * 255)
    .toString(16)
    .padStart(2, "0");
const color = ({ r, g, b, a = 1 }) => "#" + [r, g, b, a].map(channel).join("");
const alignment = {
  MIN: "flex-start",
  CENTER: "center",
  MAX: "flex-end",
  SPACE_BETWEEN: "space-between",
  BASELINE: "baseline",
};

export function importFigma(
  { node, images = {}, variables = {} },
  { page, parent = null, x = 0, y = 0 },
) {
  const layers = [],
    tokens = [],
    warnings = new Set(),
    bindings = new Map();
  function bound(alias, kind, value) {
    if (Array.isArray(alias)) {
      if (alias.some((entry) => entry.id !== alias[0]?.id)) {
        warnings.add("Mixed variable bindings use their resolved values");
        return value;
      }
      alias = alias[0];
    }
    if (!alias) return value;
    const variable = variables[alias.id];
    if (!variable) {
      warnings.add("Unavailable variables use their resolved values");
      return value;
    }
    const key = JSON.stringify([alias.id, kind, value]);
    if (!bindings.has(key)) {
      const id = uid();
      tokens.push({ id, kind, name: variable.name, value });
      bindings.set(key, "@" + id);
    }
    return bindings.get(key);
  }
  function visit(n, parentId, origin) {
    if (n.visible === false) return;
    const box = n.absoluteBoundingBox;
    if (!box) {
      warnings.add("Skipped layer without bounds: " + n.name);
      return;
    }
    const outlined = !n.fillGeometry?.length && !!n.strokeGeometry?.length;
    const paths = outlined ? n.strokeGeometry : (n.fillGeometry ?? []);
    const kind =
      n.type === "TEXT"
        ? "Text"
        : Array.isArray(n.children)
          ? "Frame"
          : paths.length && n.type !== "RECTANGLE"
            ? "Vector"
            : "Rectangle";
    const layer = newLayer(kind, page, parentId, box.x - origin.x, box.y - origin.y);
    layers.push(layer);
    layer.name = n.name;
    const s = layer.style;
    Object.assign(s, {
      width: px(box.width),
      height: px(box.height),
      opacity: (n.opacity ?? 1) * 100 + "%",
      borderRadius: bound(n.boundVariables?.topLeftRadius, "Radius", px(n.cornerRadius)),
      overflow: n.clipsContent ? "hidden" : "visible",
    });
    if (n.rectangleCornerRadii) {
      const corners = ["TopLeft", "TopRight", "BottomRight", "BottomLeft"];
      corners.forEach((corner, i) => {
        const field = corner[0].toLowerCase() + corner.slice(1) + "Radius";
        s["border" + corner + "Radius"] = bound(
          n.boundVariables?.[field],
          "Radius",
          px(n.rectangleCornerRadii[i]),
        );
      });
    }
    if (kind === "Vector") {
      layer.path = {
        d: normalizePath(paths.map((p) => p.path).join(" ")),
        width: Math.max(1, n.size?.x ?? box.width),
        height: Math.max(1, n.size?.y ?? box.height),
        fillRule: paths[0].windingRule === "EVENODD" ? "evenodd" : "nonzero",
      };
      if (outlined) {
        const bounds = rebasePath(layer.path.d);
        layer.x += bounds.x;
        layer.y += bounds.y;
        Object.assign(layer.path, { d: bounds.d, width: bounds.width, height: bounds.height });
      }
      s.width = px(layer.path.width);
      s.height = px(layer.path.height);
    }
    const flow = n.layoutMode === "HORIZONTAL" || n.layoutMode === "VERTICAL";
    const mixed =
      flow &&
      n.children?.some(
        (child) => child.visible !== false && child.layoutPositioning === "ABSOLUTE",
      );
    if (mixed) warnings.add("Frames with absolutely positioned children use fixed positions");
    if (flow && !mixed) {
      Object.assign(s, {
        display: "flex",
        flexDirection: n.layoutMode === "HORIZONTAL" ? "row" : "column",
        gap: bound(n.boundVariables?.itemSpacing, "Spacing", px(n.itemSpacing)),
        padding: [n.paddingTop, n.paddingRight, n.paddingBottom, n.paddingLeft].map(px).join(" "),
        alignItems: alignment[n.counterAxisAlignItems] ?? "flex-start",
        justifyContent: alignment[n.primaryAxisAlignItems] ?? "flex-start",
      });
    }
    if (!mixed && kind !== "Vector") {
      const horizontal = n.layoutMode === "HORIZONTAL";
      const sizing = [
        [
          "width",
          n.layoutSizingHorizontal,
          horizontal ? n.primaryAxisSizingMode : n.counterAxisSizingMode,
        ],
        [
          "height",
          n.layoutSizingVertical,
          horizontal ? n.counterAxisSizingMode : n.primaryAxisSizingMode,
        ],
      ];
      for (const [axis, mode, legacy] of sizing) {
        if (mode === "HUG" || (!mode && flow && legacy === "AUTO")) s[axis] = "fit-content";
        if (mode === "FILL") warnings.add("Fill-container sizing uses measured dimensions");
      }
    }
    if (flow && !mixed && n.layoutWrap === "WRAP") s.flexWrap = "wrap";
    if (kind === "Text") {
      layer.text = n.characters ?? "";
      const t = n.style ?? {};
      Object.assign(s, {
        fontFamily: t.fontFamily ?? s.fontFamily,
        fontSize: bound(n.boundVariables?.fontSize, "Font size", px(t.fontSize ?? 16)),
        fontWeight: String(t.fontWeight ?? 400),
        lineHeight: t.lineHeightPx ? px(t.lineHeightPx) : "normal",
        textAlign: t.textAlignHorizontal?.toLowerCase() ?? "left",
      });
      if (t.italic) s.fontStyle = "italic";
      if (t.letterSpacing != null)
        s.letterSpacing = bound(
          n.boundVariables?.letterSpacing,
          "Letter spacing",
          px(t.letterSpacing),
        );
      if (n.characterStyleOverrides?.length) warnings.add("Mixed text styles use the layer style");
    }
    layer.effects = [];
    for (const p of (outlined && kind === "Vector" ? n.strokes : n.fills) ?? []) {
      if (p.visible === false) continue;
      const fill = newEffect("Fill");
      if (p.type === "SOLID")
        fill.fields.color = bound(p.boundVariables?.color, "Color", color(p.color));
      else if (
        ["GRADIENT_LINEAR", "GRADIENT_RADIAL", "GRADIENT_ANGULAR"].includes(p.type) &&
        p.gradientStops?.length >= 2
      ) {
        const stops = p.gradientStops.map((stop) => ({
          id: uid(),
          color: bound(stop.boundVariables?.color, "Color", color(stop.color)),
          at: stop.position * 100 + "%",
        }));
        const first = stops[0],
          last = stops[stops.length - 1];
        Object.assign(fill.fields, {
          type: { GRADIENT_LINEAR: "Linear", GRADIENT_RADIAL: "Radial", GRADIENT_ANGULAR: "Conic" }[
            p.type
          ],
          color: first.color,
          startAt: first.at,
          end: last.color,
          endAt: last.at,
        });
        fill.stops = stops.slice(1, -1);
        const [start, end] = p.gradientHandlePositions ?? [];
        if (start && end)
          fill.fields.angle =
            (Math.atan2((end.x - start.x) * box.width, (start.y - end.y) * box.height) * 180) /
              Math.PI +
            "deg";
      } else if (p.type === "IMAGE" && images[p.imageRef])
        Object.assign(fill.fields, {
          type: "Image",
          image: images[p.imageRef],
          fit: p.scaleMode === "FIT" ? "contain" : "cover",
        });
      else {
        warnings.add("Skipped fill: " + p.type);
        continue;
      }
      fill.fields.opacity = (p.opacity ?? 1) * 100 + "%";
      layer.effects.push(fill);
    }
    for (const p of (outlined && kind === "Vector" ? [] : n.strokes) ?? []) {
      if (p.visible === false) continue;
      if (p.type !== "SOLID") {
        warnings.add("Skipped stroke: " + p.type);
        continue;
      }
      const stroke = newEffect(
        kind === "Vector" ? "Stroke" : kind === "Text" ? "Text stroke" : "Border",
      );
      stroke.fields.color = bound(
        p.boundVariables?.color,
        "Color",
        color({ ...p.color, a: p.opacity ?? 1 }),
      );
      stroke.fields.width = px(n.strokeWeight ?? 1);
      layer.effects.push(stroke);
    }
    if (n.rotation) warnings.add("Rotated layers use their bounding boxes");
    if (n.isMask) warnings.add("Mask clipping was omitted");
    if (n.layoutMode === "GRID") warnings.add("Grid layouts use fixed positions");
    for (const p of n.effects ?? []) {
      if (p.visible === false) continue;
      if (p.type === "DROP_SHADOW" || p.type === "INNER_SHADOW") {
        const shadow = newEffect(p.type === "DROP_SHADOW" ? "Shadow" : "Inner shadow");
        Object.assign(shadow.fields, {
          x: px(p.offset.x),
          y: px(p.offset.y),
          blur: px(p.radius),
          spread: px(p.spread),
          color: color(p.color),
        });
        layer.effects.push(shadow);
      } else if (p.type === "LAYER_BLUR" || p.type === "BACKGROUND_BLUR") {
        const blur = newEffect(p.type === "LAYER_BLUR" ? "Filter" : "Backdrop filter");
        blur.fields.amount = px(p.radius);
        layer.effects.push(blur);
      } else warnings.add("Skipped effect: " + p.type);
    }
    for (const child of n.children ?? []) visit(child, layer.id, box);
  }
  if (!node.absoluteBoundingBox) throw Error("Choose a Figma frame with bounds.");
  visit(node, parent, { x: node.absoluteBoundingBox.x - x, y: node.absoluteBoundingBox.y - y });
  if (!layers.length) throw Error("The selected Figma frame is hidden.");
  return { root: layers[0].id, layers, tokens, warnings: [...warnings] };
}
