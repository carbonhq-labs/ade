import { localCssValue } from "./model.js";
const hex = "(#[0-9a-f]{3,4}|#[0-9a-f]{6}|#[0-9a-f]{8})";
const gradientPattern = new RegExp(
  "^linear-gradient\\(90deg,\\s*" + hex + ",\\s*" + hex + "\\)$",
  "i",
);
export function gradientStops(value) {
  return gradientPattern.exec(value)?.slice(1);
}
export function spanStyle(style) {
  return style?.backgroundImage
    ? { ...style, backgroundClip: "text", color: "transparent" }
    : style;
}
export const inlineKeys = [
  "backgroundImage",
  "color",
  "fontFamily",
  "fontWeight",
  "fontStyle",
  "fontSize",
  "letterSpacing",
  "lineHeight",
  "textTransform",
  "textDecoration",
  "WebkitTextStroke",
];

export function validRuns(text, runs) {
  let end = 0;
  const boundary = (i) =>
    Number.isInteger(i) &&
    i >= 0 &&
    i <= text.length &&
    !(
      text.charCodeAt(i) >= 0xdc00 &&
      text.charCodeAt(i) <= 0xdfff &&
      text.charCodeAt(i - 1) >= 0xd800 &&
      text.charCodeAt(i - 1) <= 0xdbff
    );
  return (
    Array.isArray(runs) &&
    runs.every((run) => {
      if (
        !run ||
        !boundary(run.start) ||
        !boundary(run.end) ||
        run.start < end ||
        run.end <= run.start
      )
        return false;
      end = run.end;
      return (
        run.style &&
        typeof run.style === "object" &&
        !Array.isArray(run.style) &&
        Object.entries(run.style).every(
          ([key, value]) =>
            inlineKeys.includes(key) &&
            typeof value === "string" &&
            localCssValue(value) &&
            (key !== "backgroundImage" || gradientStops(value)) &&
            !/[;{}]/.test(value),
        )
      );
    })
  );
}

export function segments({ text, runs = [] }) {
  const result = [];
  let offset = 0;
  for (const { start, end, style } of runs) {
    if (offset < start)
      result.push({
        start: offset,
        end: start,
        text: text.slice(offset, start),
      });
    result.push({ start, end, style, text: text.slice(start, end) });
    offset = end;
  }
  if (offset < text.length)
    result.push({ start: offset, end: text.length, text: text.slice(offset) });
  return result;
}

export function styleRange(layer, start, end, style) {
  if (!validRuns(layer.text, [{ start, end, style }]))
    throw Error("Invalid text range or inline style.");
  const runs = [];
  for (const part of segments(layer)) {
    const cuts = [
      part.start,
      ...[start, end].filter((i) => i > part.start && i < part.end),
      part.end,
    ];
    for (let i = 1; i < cuts.length; i++) {
      const left = cuts[i - 1],
        right = cuts[i];
      const merged =
        left >= start && right <= end
          ? { ...part.style, ...style }
          : part.style;
      if (merged) runs.push({ start: left, end: right, style: merged });
    }
  }
  return runs;
}

export function editText(layer, text, caret, selection) {
  if (!layer.runs?.length) return { ...layer, text };
  // Anchor the unchanged suffix at the caret. Repeated characters alone cannot locate a deletion.
  let oldEnd = layer.text.length, newEnd = text.length;
  while (newEnd > caret && oldEnd > 0 && layer.text[oldEnd - 1] === text[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  let limit = Math.min(oldEnd, newEnd);
  if (selection?.end === oldEnd && selection.start <= limit)
    limit = selection.start;
  let start = 0;
  while (start < limit && layer.text[start] === text[start]) start++;
  const delta = newEnd - oldEnd;
  const runs = layer.runs
    .map((run) => ({
      ...run,
      start:
        run.start < start
          ? run.start
          : run.start >= oldEnd
            ? run.start + delta
            : start,
      end:
        run.end <= start
          ? run.end
          : run.end >= oldEnd
            ? run.end + delta
            : start,
    }))
    .filter((run) => run.start < run.end && validRuns(text, [run]));
  return { ...layer, text, runs };
}
