import { resolve, type Token } from "./document";

export type Rgba = { r: number; g: number; b: number; a: number };

const parsed = new Map<string, Rgba | null>();
let context: CanvasRenderingContext2D | null | undefined;

/** Reads any CSS color into channels, through a 2D context for anything that is not hex. */
export function parseColor(value: string): Rgba | null {
  const v = value?.trim();
  if (!v) return null;
  const hit = parsed.get(v);
  if (hit !== undefined) return hit;
  let out: Rgba | null = null;
  const short = /^#([\da-f])([\da-f])([\da-f])([\da-f])?$/i.exec(v);
  const long = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})([\da-f]{2})?$/i.exec(v);
  if (short || long) {
    const parts = (short ? short.slice(1).map((p) => p && p + p) : long!.slice(1)).map((p) =>
      p ? parseInt(p, 16) : 255,
    );
    out = { r: parts[0], g: parts[1], b: parts[2], a: parts[3] / 255 };
  } else if (typeof document !== "undefined" && CSS.supports("color", v)) {
    context ??= document.createElement("canvas").getContext("2d");
    if (context) {
      context.fillStyle = "#000";
      context.fillStyle = v;
      const s = String(context.fillStyle);
      const rgba = /^rgba?\(([^)]+)\)$/.exec(s);
      if (s.startsWith("#")) out = parseColor(s);
      else if (rgba) {
        const [r, g, b, a = "1"] = rgba[1].split(",").map((p) => p.trim());
        out = { r: +r, g: +g, b: +b, a: +a };
      }
    }
  }
  if (parsed.size > 500) parsed.clear();
  parsed.set(v, out);
  return out;
}

const byte = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");

/** Writes channels as `#rrggbb`, adding the alpha byte only when it is not opaque. */
export function toHex(c: Rgba, alpha = c.a) {
  return "#" + byte(c.r) + byte(c.g) + byte(c.b) + (alpha >= 1 ? "" : byte(alpha * 255));
}

/** One spelling per color, so `#FFF` and `#ffffffff` group together. */
export function colorKey(value: string) {
  const c = parseColor(value);
  return c ? toHex(c) : value.trim().toLowerCase();
}

/** Alpha of a stored color as a 0–100 percentage, or null where it cannot be read. */
export function alphaOf(value: string, tokens: Token[]) {
  const c = parseColor(resolve(value, tokens));
  return c ? Math.round(c.a * 100) : null;
}

/** The same color at a new alpha, or null for one that cannot be read. */
export function withAlpha(value: string, tokens: Token[], percent: number) {
  const c = parseColor(resolve(value, tokens));
  return c ? toHex(c, percent / 100) : null;
}
