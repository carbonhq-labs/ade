import { newLayer, type Layer, type LayerKind } from "@/components/canvases/document";
import { normalizePath, resizePath } from "@/components/canvases/vectorPath";
import { ORB_PATH } from "@/lib/orbDots";

/**
 * The AI-adoption waffle poster, after Damian Player's Feb 2026 one, restated for Dec 2026
 * in Carbon's dark look. Every dot is 1/2,500 of the world; tiers are exclusive, each person
 * counted at their most advanced use. Figures are mid-points of ranges the sources disagree
 * on, so the legend prints the range and the grid draws the mid-point.
 *
 * - World, ~8.3B: UN World Population Prospects (8.30B on 1 Jul 2026, ~69M/yr growth).
 * - AI users, ~2.2B: Menlo Ventures (~2B) and DataReportal (2.42B, may double count).
 * - Paid plans, ~60–100M: OpenAI's ~50M paying ChatGPT subscribers (Feb 2026) and growth
 *   since, plus Gemini, Claude and others; none publish a current total.
 * - Coding agents, ~15–30M: Codex's 5M+ weekly users (OpenAI, Jun 2026) and later claims of
 *   20M+, Claude Code's estimated reach (JetBrains: 39% of professional developers).
 */
export const tiers = [
  { name: "Never used AI", dots: 1837, value: "~6.1B", share: "74%", color: "#38383c" },
  { name: "Free chatbot user", dots: 632, value: "~2.1B", share: "25%", color: "#2393f1" },
  { name: "Pays for an AI plan", dots: 24, value: "~60–100M", share: "~1%", color: "#d28e05" },
  // The coding-agent tier, named for who reads a Carbon poster.
  { name: "You’re probably here", dots: 7, value: "~15–30M", share: "~0.3%", color: "#e24d8b" },
] as const;

const W = 1080,
  H = 1350,
  COLS = 50,
  SIZE = 16,
  GAP = 3,
  R = 3;
const CELL = SIZE + GAP;
const GRID = COLS * CELL - GAP;

const sans = "Carbon Sans Variable, system-ui, sans-serif";
const mono = "Geist Mono Variable, ui-monospace, monospace";

/** One rounded square, as path commands at the cell's top-left. */
function dot(x: number, y: number) {
  const s = SIZE - 2 * R;
  return `M${x + R} ${y}h${s}a${R} ${R} 0 0 1 ${R} ${R}v${s}a${R} ${R} 0 0 1 -${R} ${R}h-${s}a${R} ${R} 0 0 1 -${R} -${R}v-${s}a${R} ${R} 0 0 1 ${R} -${R}z`;
}

/** Builds the poster as ordinary canvas layers on `page`: a frame, text, and one vector per tier. */
export function posterLayers(page: string): Layer[] {
  const out: Layer[] = [];
  const add = (kind: LayerKind, parent: Layer | null, x: number, y: number, name: string, style: Record<string, string>, fill?: string) => {
    const l = newLayer(kind, page, parent?.id ?? null, x, y);
    l.name = name;
    l.style = { ...l.style, ...style };
    if (fill) l.effects[0].fields.color = fill;
    out.push(l);
    return l;
  };
  const text = (parent: Layer, x: number, y: number, name: string, value: string, style: Record<string, string>, fill: string) => {
    const l = add("Text", parent, x, y, name, { width: "max-content", ...style }, fill);
    l.text = value;
    return l;
  };
  const vector = (parent: Layer, x: number, y: number, name: string, d: string, w: number, h: number, size: number, fill: string, evenodd = false) => {
    // A saved canvas takes only a normalized path whose box is exactly its layer's.
    const path = resizePath({ d: normalizePath(d), width: w, height: h, fillRule: evenodd ? "evenodd" : "nonzero" }, size, (size * h) / w);
    const l = add("Vector", parent, x, y, name, { width: path.width + "px", height: path.height + "px" }, fill);
    l.path = path;
    l.effects[1].enabled = false;
    return l;
  };

  const poster = add("Frame", null, 0, 0, "AI adoption poster", { width: W + "px", height: H + "px", overflow: "hidden" }, "#111113");

  const centered = { width: W - 128 + "px", textAlign: "center" };
  text(poster, 64, 72, "Title", "Each dot is ~3.3 million people", { ...centered, fontFamily: sans, fontSize: "52px", fontWeight: "600", letterSpacing: "-1px" }, "#f2f2f3");
  text(
    poster,
    64,
    146,
    "Subtitle",
    "2,500 dots = 8.3 billion humans. Color = most advanced AI interaction, Dec 2026.",
    { ...centered, fontFamily: mono, fontSize: "16px" },
    "#8b8b93",
  );

  // Dots fill row by row from the top, the rarest tiers landing last, bottom right.
  const top = 196,
    left = (W - GRID) / 2;
  let index = 0;
  for (const tier of tiers) {
    let d = "";
    for (let i = 0; i < tier.dots; i++, index++) d += dot((index % COLS) * CELL, Math.floor(index / COLS) * CELL);
    vector(poster, left, top, `Dots · ${tier.name}`, d, GRID, GRID, GRID, tier.color);
  }

  // The legend: two centred rows of auto layout items, swatch then label, value and share.
  const legend = add("Frame", poster, 64, top + GRID + 34, "Legend", {
    width: W - 128 + "px",
    height: "fit-content",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: "14px",
    overflow: "visible",
  }, "transparent");
  for (const pair of [tiers.slice(0, 2), tiers.slice(2)]) {
    const row = add("Frame", legend, 0, 0, "Legend row", {
      width: "fit-content",
      height: "fit-content",
      display: "flex",
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "flex-start",
      gap: "40px",
      overflow: "visible",
    }, "transparent");
    for (const tier of pair) {
      const item = add("Frame", row, 0, 0, tier.name, {
        width: "fit-content",
        height: "fit-content",
        display: "flex",
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "flex-start",
        gap: "8px",
        overflow: "visible",
      }, "transparent");
      add("Rectangle", item, 0, 0, "Swatch", { width: "16px", height: "16px", borderRadius: "3px" }, tier.color);
      text(item, 0, 0, "Label", `${tier.name} ·`, { fontFamily: mono, fontSize: "15px" }, "#a4a4ac");
      text(item, 0, 0, "Value", tier.value, { fontFamily: mono, fontSize: "15px", fontWeight: "700" }, "#f2f2f3");
      text(item, 0, 0, "Share", `(${tier.share})`, { fontFamily: mono, fontSize: "15px" }, "#6c6c74");
    }
  }

  // Footer: Carbon's orb and wordmark, then where the numbers came from.
  const brand = add("Frame", poster, 64, H - 78, "Carbon", {
    width: "fit-content",
    height: "fit-content",
    display: "flex",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: "10px",
    overflow: "visible",
  }, "transparent");
  vector(brand, 0, 0, "Orb", ORB_PATH, 640, 640, 28, "#ecebe4");
  text(brand, 0, 0, "Wordmark", "Carbon", { fontFamily: sans, fontSize: "22px", fontWeight: "600", letterSpacing: "-0.3px" }, "#f2f2f3");
  text(
    poster,
    300,
    H - 82,
    "Sources",
    "Sources: UN WPP (population) · Menlo Ventures, DataReportal (AI users)\nOpenAI (paid plans, Codex) · JetBrains 2026 (coding agents) · Estimates, Dec 2026",
    { width: W - 364 + "px", textAlign: "right", fontFamily: sans, fontSize: "12px", lineHeight: "1.6" },
    "#6c6c74",
  );
  return out;
}
