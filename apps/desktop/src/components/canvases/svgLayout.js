import { flowDisplay } from "./model.js";

function length(value, basis, fallback = 0) {
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(px|%|rem)?$/.exec(value ?? "");
  if (!match) return fallback;
  const n = Number(match[1]);
  if (match[2] === "%") return basis == null ? fallback : (n * basis) / 100;
  return match[2] === "rem" ? n * 16 : n;
}

function insets(frame, style, basis, resolve) {
  const [top, right = top, bottom = top, left = right] = (style.padding || "0").trim().split(/\s+/);
  const padding = [top, right, bottom, left];
  return ["Top", "Right", "Bottom", "Left"].map((side, i) => {
    const border = frame.effects.find(
      (e) =>
        e.enabled &&
        e.kind === "Border" &&
        (!e.fields.sides || e.fields.sides === "All" || e.fields.sides === side),
    );
    return length(padding[i], basis) + (border ? length(resolve(border.fields.width), 0) : 0);
  });
}

function aligned(value, space, reversed = false) {
  if (reversed && value === "start") return space;
  if (reversed && value === "end") return 0;
  if (value === "end" || value === "flex-end") return space;
  return value === "center" ? space / 2 : 0;
}

function distribution(value, free, count, reversed) {
  if (free > 0 && count) {
    if (value === "space-between" && count > 1) return [0, free / (count - 1)];
    if (value === "space-around") return [free / (2 * count), free / count];
    if (value === "space-evenly") return [free / (count + 1), free / (count + 1)];
  }
  return [aligned(value, free, reversed), 0];
}

function flexLines(items, main, cross, gap, limit) {
  const lines = [];
  let line;
  for (const item of items) {
    if (!line || line.used + gap + item[main] > limit) {
      line = { items: [], used: 0, cross: 0 };
      lines.push(line);
    }
    line.used += (line.items.length ? gap : 0) + item[main];
    line.cross = Math.max(line.cross, item[cross]);
    line.items.push(item);
  }
  return lines;
}

function rowsOf(items, count) {
  const rows = [];
  for (let i = 0; i < items.length; i += count) rows.push(items.slice(i, i + count));
  return rows;
}

function largest(items, axis) {
  return items.reduce((size, item) => Math.max(size, item[axis]), 0);
}

// The CLI has no browser layout tree. Size the inspector's tracks and flex lines before drawing native SVG shapes.
export function exportBoxes(doc, root, children, resolve) {
  const byId = new Map(doc.elements.map((layer) => [layer.id, layer]));
  const ancestors = new Set();
  let outer = root;
  while (outer.parent) {
    ancestors.add(outer.id);
    outer = byId.get(outer.parent);
  }
  const boxes = new Map();
  const styles = new Map();
  const intrinsic = new Map();
  function styleOf(layer) {
    if (!styles.has(layer))
      styles.set(layer, Object.fromEntries(Object.entries(layer.style).map(([k, v]) => [k, resolve(v)])));
    return styles.get(layer);
  }

  function size(layer, parentWidth, parentHeight) {
    const style = styleOf(layer);
    let width = length(style.width, parentWidth, NaN);
    let height = length(style.height, parentHeight, NaN);
    if (Number.isFinite(width) && Number.isFinite(height)) return { width, height };
    const key = String(width) + "/" + String(height);
    const cached = intrinsic.get(layer)?.get(key);
    if (cached) return { ...cached };

    const kids = children.get(layer.id) ?? [];
    const flow = flowDisplay(style.display);
    if (flow) {
      const [t, r, b, l] = insets(layer, style, parentWidth, resolve);
      const [rowGap, colGap = rowGap] = (style.gap || "0").trim().split(/\s+/);
      const gx = length(colGap, width) || 0,
        gy = length(rowGap, height) || 0;
      const measures = kids.map((child) => size(child, null, null));
      if (flow === "grid") {
        const cols = columns(style);
        if (!Number.isFinite(width)) width = cols * largest(measures, "width") + (cols - 1) * gx + l + r;
        if (!Number.isFinite(height)) {
          const cellWidth = Math.max(0, (width - l - r - (cols - 1) * gx) / cols);
          const rows = rowsOf(
            kids.map((child) => size(child, cellWidth, null)),
            cols,
          );
          height =
            rows.reduce((n, row) => n + largest(row, "height"), t + b) + Math.max(0, rows.length - 1) * gy;
        }
      } else {
        const row = !(style.flexDirection ?? "row").startsWith("column");
        const limit = row ? width - l - r : height - t - b;
        const lines = flexLines(
          measures,
          row ? "width" : "height",
          row ? "height" : "width",
          row ? gx : gy,
          style.flexWrap?.startsWith("wrap") && Number.isFinite(limit) ? limit : Infinity,
        );
        const main = largest(lines, "used");
        const cross =
          lines.reduce((n, line) => n + line.cross, 0) + Math.max(0, lines.length - 1) * (row ? gy : gx);
        if (!Number.isFinite(width)) width = l + r + (row ? main : cross);
        if (!Number.isFinite(height)) height = t + b + (row ? cross : main);
      }
    } else {
      const font = length(style.fontSize, 16, 16);
      const leading = /^[\d.]+$/.test(style.lineHeight)
        ? font * Number(style.lineHeight)
        : length(style.lineHeight, font, font * 1.4);
      const [t, r, b, l] = insets(layer, style, parentWidth, resolve);
      const lines = layer.kind === "Text" ? layer.text.split("\n") : [];
      if (!Number.isFinite(width))
        width = l + r + lines.reduce((longest, line) => Math.max(longest, line.length * font * 0.5), 0);
      if (!Number.isFinite(height))
        height = t + b + lines.length * leading;
    }
    if (!intrinsic.has(layer)) intrinsic.set(layer, new Map());
    intrinsic.get(layer).set(key, { width, height });
    return { width, height };
  }
  function columns(style) {
    return Math.max(1, Number(style.gridTemplateColumns?.match(/^repeat\(\s*(\d+)/)?.[1] ?? 3));
  }
  function place(layer, box, inside, containingWidth) {
    boxes.set(layer.id, box);
    const kids = children.get(layer.id);
    if (!kids?.length) return;
    const style = styleOf(layer);
    function visit(child, childBox, parentWidth) {
      if (inside || ancestors.has(child.id)) place(child, childBox, inside || child.id === root.id, parentWidth);
    }
    const flow = flowDisplay(style.display);
    if (!flow) {
      for (const child of kids) visit(child, { ...size(child, box.width, box.height), x: child.x, y: child.y }, box.width);
      return;
    }
    const [top, right, bottom, left] = insets(layer, style, containingWidth, resolve);
    const width = Math.max(0, box.width - left - right),
      height = Math.max(0, box.height - top - bottom);
    const [rowGap, colGap = rowGap] = (style.gap || "0").trim().split(/\s+/);
    const gx = length(colGap, width),
      gy = length(rowGap, height);
    if (flow === "grid") {
      const cols = columns(style);
      const track = Math.max(0, (width - (cols - 1) * gx) / cols);
      let y = top;
      for (const row of rowsOf(kids, cols)) {
        const rowHeight = largest(
          row.map((child) => size(child, track, null)),
          "height",
        );
        row.forEach((child, col) => {
          const childBox = size(child, track, rowHeight);
          visit(child, {
            ...childBox,
            x: left + col * (track + gx) + aligned(style.justifyItems, track - childBox.width),
            y: y + aligned(style.alignItems, rowHeight - childBox.height),
          }, track);
        });
        y += rowHeight + gy;
      }
      return;
    }
    const horizontal = !(style.flexDirection ?? "row").startsWith("column");
    const reverse = style.flexDirection?.endsWith("-reverse");
    const wrap = style.flexWrap?.startsWith("wrap");
    const main = horizontal ? "width" : "height",
      cross = horizontal ? "height" : "width";
    const mainSize = horizontal ? width : height,
      crossSize = horizontal ? height : width;
    const gap = horizontal ? gx : gy,
      crossGap = horizontal ? gy : gx;
    const items = kids.map((child) => ({ layer: child, ...size(child, width, height) }));
    const lines = flexLines(items, main, cross, gap, wrap ? mainSize : Infinity);
    const usedCross = lines.reduce((n, line) => n + line.cross, 0) + (lines.length - 1) * crossGap;
    const stretch = Math.max(0, crossSize - usedCross) / lines.length;
    let lineStart = 0;
    for (const line of lines) {
      const lineSize = wrap ? line.cross + stretch : crossSize;
      const [start, extraGap] = distribution(style.justifyContent, mainSize - line.used, line.items.length, reverse);
      let offset = start;
      for (const item of line.items) {
        const m = reverse ? mainSize - offset - item[main] : offset;
        const c = lineStart + aligned(style.alignItems, lineSize - item[cross], style.flexWrap === "wrap-reverse");
        const across = style.flexWrap === "wrap-reverse" ? crossSize - c - item[cross] : c;
        visit(item.layer, {
          width: item.width,
          height: item.height,
          x: left + (horizontal ? m : across),
          y: top + (horizontal ? across : m),
        }, width);
        offset += item[main] + gap + extraGap;
      }
      lineStart += lineSize + crossGap;
    }
  }
  place(outer, { ...size(outer, null, null), x: outer.x, y: outer.y }, outer === root, null);
  return boxes;
}
