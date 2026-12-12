"use client";

import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";

import { DOTTED_GUIDE } from "./dottedGuide";
import { FontWeightSelector, useFontWeight, type FontWeight } from "./FontWeightSelector";
import { GLYPH_GROUPS } from "./glyphs";
import { TextureOutline24 } from "./icons/TextureOutline24";
import { VectorOutline24 } from "./icons/VectorOutline24";
import s from "./GlyphInspector.module.css";

/// [glyph name, advance, ...contours]; a contour is flat x, y, on-curve
/// triples in font units, components already decomposed.
type Outline = [string, number, ...number[][]];
type Outlines = Record<string, Outline>;
type OutlineResult = { weight: FontWeight; glyphs: Outlines | null };
type Point = { x: number; y: number; on: boolean };
type Mode = "solid" | "anchors";

const CHARS = GLYPH_GROUPS.flatMap((g) => [...g.chars]);
const X_HEIGHT = { 100: 530, 400: 530, 500: 532, 700: 536, 900: 540 } satisfies Record<FontWeight, number>;
const MODES = [
  { value: "solid", label: "Solid", icon: <TextureOutline24 aria-hidden="true" className={s.textureIcon} viewBox="2 2 20 20" /> },
  { value: "anchors", label: "Anchors", icon: <VectorOutline24 aria-hidden="true" /> },
] as const;

// Leave space for anchor markers beyond the tallest accent and deepest descender.
const VIEW = { x: -640, y: -1110, w: 1280, h: 1390 };
const outlineRequests = new Map<FontWeight, Promise<Outlines>>();
const guideStops = [
  [0, 0],
  [DOTTED_GUIDE.fadeStart, DOTTED_GUIDE.opacity],
  [DOTTED_GUIDE.fadeEnd, DOTTED_GUIDE.opacity],
  [1, 0],
].map(([offset, opacity]) => (
  <stop key={offset} offset={offset} stopOpacity={opacity} style={{ stopColor: "var(--specimen-paper)" }} />
));

function loadOutlines(weight: FontWeight) {
  const cached = outlineRequests.get(weight);
  if (cached) return cached;

  const file = weight === 400 ? "outlines.json" : `outlines-${weight}.json`;
  const request = fetch(`/fonts/carbon-sans-variable/${file}`)
    .then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.json() as Promise<{ glyphs: Outlines }>;
    })
    .then((d) => d.glyphs)
    .catch((e: unknown) => {
      outlineRequests.delete(weight);
      throw e;
    });
  outlineRequests.set(weight, request);
  return request;
}

const codepoint = (c: string) => `U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;

/// A contour's points in preview space: centred on the advance, y flipped.
function points(contour: number[], dx: number): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < contour.length; i += 3) {
    out.push({ x: contour[i] + dx, y: -contour[i + 1], on: contour[i + 2] === 1 });
  }
  return out;
}

const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, on: true });

/// TrueType quadratic contour to SVG: two off-curve points in a row imply an
/// on-curve point halfway between them.
function contourPath(pts: Point[]) {
  if (pts.length === 0) return "";
  const first = pts.findIndex((p) => p.on);
  const start = first >= 0 ? pts[first] : mid(pts[pts.length - 1], pts[0]);
  const rest = first >= 0 ? [...pts.slice(first + 1), ...pts.slice(0, first)] : pts;
  let d = `M${start.x} ${start.y}`;
  let ctrl: Point | null = null;
  for (const p of [...rest, start]) {
    if (p.on) {
      d += ctrl ? `Q${ctrl.x} ${ctrl.y} ${p.x} ${p.y}` : `L${p.x} ${p.y}`;
      ctrl = null;
    } else {
      if (ctrl) {
        const m = mid(ctrl, p);
        d += `Q${ctrl.x} ${ctrl.y} ${m.x} ${m.y}`;
      }
      ctrl = p;
    }
  }
  return `${d}Z`;
}

function AdvanceGuides({ advance = 0 }: { advance?: number }) {
  const half = advance / 2;
  return (
    <>
      <line className={s.advance} x1={-half} x2={-half} y1={VIEW.y} y2={VIEW.y + VIEW.h} />
      <line className={s.advance} x1={half} x2={half} y1={VIEW.y} y2={VIEW.y + VIEW.h} />
    </>
  );
}

function SolidGlyph({ glyph, weight, waiting }: { glyph: string; weight: FontWeight; waiting: boolean }) {
  const text = useRef<SVGTextElement>(null);
  const guides = useRef<SVGGElement>(null);

  useEffect(() => {
    const shape = text.current;
    const rails = guides.current;
    if (!shape || !rails) return;

    const [left, right] = rails.querySelectorAll("line");
    let frame = 0;
    let live = true;
    const measure = () => {
      if (!live) return;
      const half = shape.getComputedTextLength() / 2;
      left.style.transform = `translateX(${-half}px)`;
      right.style.transform = `translateX(${half}px)`;
      rails.setAttribute("visibility", half > 0 ? "visible" : "hidden");
    };

    const update = () => {
      measure();
      const resizing = shape.getAnimations().some((animation) =>
        "transitionProperty" in animation &&
        animation.transitionProperty === "font-weight" &&
        animation.playState === "running",
      );
      if (resizing) frame = requestAnimationFrame(update);
    };

    update();
    void document.fonts.ready.then(measure);
    return () => {
      live = false;
      cancelAnimationFrame(frame);
    };
  }, [glyph, weight]);

  return (
    <>
      <g ref={guides} visibility="hidden"><AdvanceGuides /></g>
      <text
        ref={text}
        x={0}
        y={0}
        textAnchor="middle"
        fontSize={1000}
        className={waiting ? `${s.glyph} ${s.waiting}` : s.glyph}
      >
        {glyph}
      </text>
    </>
  );
}

function Anchors({ outline }: { outline: Outline }) {
  const [, advance, ...contours] = outline;
  const dx = -advance / 2;
  const all = contours.map((c) => points(c, dx));
  return (
    <g>
      <AdvanceGuides advance={advance} />
      <path className={s.outline} d={all.map(contourPath).join("")} />
      {all.map((pts, ci) =>
        pts.map((p, i) => {
          const next = pts[(i + 1) % pts.length];
          return p.on && next.on ? null : (
            <line key={`h${ci}-${i}`} className={s.handle} x1={p.x} y1={p.y} x2={next.x} y2={next.y} />
          );
        }),
      )}
      {all.map((pts, ci) =>
        pts.map((p, i) =>
          p.on ? (
            <rect key={`p${ci}-${i}`} className={s.onCurve} x={p.x - 9} y={p.y - 9} width={18} height={18} />
          ) : (
            <circle key={`p${ci}-${i}`} className={s.offCurve} cx={p.x} cy={p.y} r={8} />
          ),
        ),
      )}
    </g>
  );
}

function AnimatedAnchors({ outline }: { outline: Outline }) {
  const [shown, setShown] = useState(outline);
  const painted = useRef(outline);

  useEffect(() => {
    const from = painted.current;
    if (from === outline) return;

    const [, fromAdvance, ...fromContours] = from;
    const [name, advance, ...contours] = outline;
    const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
    const compatible = fromContours.length === contours.length && contours.every((contour, index) =>
      contour.length === fromContours[index].length &&
      contour.every((value, point) => point % 3 !== 2 || value === fromContours[index][point]),
    );
    if (!compatible || reduceMotion.matches) {
      painted.current = outline;
      setShown(outline);
      return;
    }

    const timing = new KeyframeEffect(null, [], { duration: 320, easing: "ease-out", fill: "both" });
    const motion = new Animation(timing, document.timeline);
    let request = 0;
    const step = () => {
      const progress = timing.getComputedTiming().progress ?? 0;
      if (progress >= 1 || reduceMotion.matches) {
        painted.current = outline;
        setShown(outline);
        return;
      }

      const contoursAtFrame = contours.map((contour, index) => {
        const source = fromContours[index];
        return contour.map((value, point) => point % 3 === 2 ? value : source[point] + (value - source[point]) * progress);
      });
      painted.current = [name, fromAdvance + (advance - fromAdvance) * progress, ...contoursAtFrame];
      setShown(painted.current);
      request = requestAnimationFrame(step);
    };
    motion.play();
    request = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(request);
      motion.cancel();
    };
  }, [outline]);

  return <Anchors outline={shown} />;
}

/// The /font glyph inspector: a preview with Solid and Anchors views beside a
/// grid of every character the font maps.
export function GlyphInspector() {
  const { weight } = useFontWeight();
  const gradientId = useId();
  const [selected, setSelected] = useState("A");
  const [mode, setMode] = useState<Mode>("solid");
  const [result, setResult] = useState<OutlineResult | null>(null);
  const [attempt, setAttempt] = useState(0);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (mode !== "anchors") return;
    let live = true;
    loadOutlines(weight).then(
      (glyphs) => live && setResult({ weight, glyphs }),
      () => live && setResult({ weight, glyphs: null }),
    );
    return () => {
      live = false;
    };
  }, [mode, weight, attempt]);

  const retry = () => {
    setResult(null);
    setAttempt((previous) => previous + 1);
  };

  const cell = (c: string) =>
    list.current?.querySelector<HTMLButtonElement>(`[data-char="${CSS.escape(c)}"]`) ?? null;

  const move = (c: string) => {
    setSelected(c);
    const el = cell(c);
    el?.focus({ preventScroll: true });
    el?.scrollIntoView({ block: "nearest" });
  };

  /// Arrows move through the grid as laid out: Up and Down take the nearest
  /// cell in the next row, so the column count never has to be known.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = CHARS.indexOf(selected);
    if (e.key === "ArrowRight") return e.preventDefault(), move(CHARS[Math.min(i + 1, CHARS.length - 1)]);
    if (e.key === "ArrowLeft") return e.preventDefault(), move(CHARS[Math.max(i - 1, 0)]);
    if (e.key === "Home") return e.preventDefault(), move(CHARS[0]);
    if (e.key === "End") return e.preventDefault(), move(CHARS[CHARS.length - 1]);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const here = cell(selected)?.getBoundingClientRect();
      if (!here) return;
      const down = e.key === "ArrowDown";
      let best: string | null = null;
      let bestRow = Infinity;
      let bestDx = Infinity;
      for (const el of list.current?.querySelectorAll<HTMLButtonElement>("[data-char]") ?? []) {
        const c = el.dataset.char!;
        const r = el.getBoundingClientRect();
        const dy = down ? r.top - here.top : here.top - r.top;
        if (dy < 1) continue;
        const dx = Math.abs(r.left - here.left);
        if (dy < bestRow - 1 || (Math.abs(dy - bestRow) < 1 && dx < bestDx)) {
          best = c;
          bestRow = dy;
          bestDx = dx;
        }
      }
      if (best) move(best);
      return;
    }
    // Typing a character jumps to it.
    if (e.key.length <= 2 && !e.metaKey && !e.ctrlKey && !e.altKey && CHARS.includes(e.key)) {
      e.preventDefault();
      move(e.key);
    }
  };

  const currentResult = result?.weight === weight ? result : null;
  const outline = result?.glyphs?.[selected];
  const anchored = mode === "anchors" && outline;
  const guides = [
    { name: "Cap height", at: 710 },
    { name: "x-height", at: X_HEIGHT[weight] },
    { name: "Baseline", at: 0 },
    { name: "Descender", at: -150 },
  ];

  return (
    <section aria-labelledby="inspector-title" className={s.inspector}>
      <h2 id="inspector-title" className={s.hidden}>Glyph inspector</h2>
      <div className={s.frame}>
        <div className={s.preview}>
          <fieldset className={s.modes}>
            <legend className={s.hidden}>View</legend>
            {MODES.map(({ value, label, icon }) => (
              <label key={value} className={s.mode}>
                <input
                  type="radio"
                  name="glyph-view"
                  value={value}
                  checked={mode === value}
                  onChange={() => setMode(value)}
                  className={s.hidden}
                />
                {icon}
                {label}
              </label>
            ))}
          </fieldset>

          <div className={s.stage}>
            <svg
              role="img"
              aria-label={`${selected}, ${codepoint(selected)}, ${anchored ? "outline with points" : "solid"}`}
              viewBox={`${VIEW.x} ${VIEW.y} ${VIEW.w} ${VIEW.h}`}
              className={s.svg}
              style={{
                "--guide-stroke": `url(#${gradientId}-horizontal)`,
                "--advance-stroke": `url(#${gradientId}-vertical)`,
              } as CSSProperties}
            >
              <defs>
                <linearGradient id={`${gradientId}-horizontal`} gradientUnits="userSpaceOnUse" x1={VIEW.x} x2={VIEW.x + VIEW.w} y1={0} y2={0}>
                  {guideStops}
                </linearGradient>
                <linearGradient id={`${gradientId}-vertical`} gradientUnits="userSpaceOnUse" x1={0} x2={0} y1={VIEW.y} y2={VIEW.y + VIEW.h}>
                  {guideStops}
                </linearGradient>
              </defs>
              {guides.map((g) => (
                <line
                  key={g.name}
                  className={s.guide}
                  x1={VIEW.x}
                  x2={VIEW.x + VIEW.w}
                  style={{ transform: `translateY(${-g.at}px)` }}
                />
              ))}
              {anchored ? (
                <AnimatedAnchors key={selected} outline={outline} />
              ) : (
                <SolidGlyph glyph={selected} weight={weight} waiting={mode === "anchors"} />
              )}
            </svg>
            {guides.map((g) => (
              <span
                key={g.name}
                aria-hidden="true"
                className={s.guideLabel}
                style={{ top: `${((-g.at - VIEW.y) / VIEW.h) * 100}%` }}
              >
                {g.name}
                <b className={s.chip}>{g.at < 0 ? `−${-g.at}` : g.at}</b>
              </span>
            ))}
          </div>

          <div className={s.controls}>
            {mode === "anchors" && !currentResult?.glyphs?.[selected] && (
              <div className={s.status}>
                <span role="status">{currentResult ? "Outlines failed to load." : "Loading outlines…"}</span>
                {currentResult && <button type="button" className={s.retry} onClick={retry}>Retry</button>}
              </div>
            )}
            <FontWeightSelector name="glyph-weight" label="Glyph weight" />
          </div>
        </div>

        <div ref={list} role="listbox" aria-label="Characters" className={s.list} onKeyDown={onKeyDown}>
          {CHARS.map((c) => (
            <button
              key={c}
              type="button"
              role="option"
              aria-selected={c === selected}
              aria-label={`${c} ${codepoint(c)}`}
              tabIndex={c === selected ? 0 : -1}
              className={s.cell}
              data-char={c}
              onClick={() => move(c)}
            >
              {c}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
