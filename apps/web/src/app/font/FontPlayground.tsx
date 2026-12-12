"use client";

import { ChevronDown, Italic, RotateCcw, TextAlignCenter, TextAlignEnd, TextAlignStart } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { FONT_WEIGHT_NAMES } from "./fontWeights";
import pageStyles from "./page.module.css";
import s from "./FontPlayground.module.css";

const SAMPLE = "What will you\nbuild next?";
const ALIGNMENTS = [
  { value: "left", label: "Left", Icon: TextAlignStart },
  { value: "center", label: "Center", Icon: TextAlignCenter },
  { value: "right", label: "Right", Icon: TextAlignEnd },
] as const;

type Settings = {
  weight: number;
  size: number | null;
  spacing: number;
  align: (typeof ALIGNMENTS)[number]["value"];
  slanted: boolean;
};

const DEFAULTS: Settings = {
  weight: 100,
  size: null,
  spacing: -3,
  align: "center",
  slanted: false,
};
const DEFAULT_SIZE = 160;
const MIN_SIZE = 16;
const MAX_SIZE = 240;

function RangeControl({ label, min, max, value, unit, onChange }: {
  label: string;
  min: number;
  max: number;
  value: number;
  unit?: "px" | "%";
  onChange: (value: number) => void;
}) {
  return (
    <label className={s.range}>
      <span className={s.rangeLabel}>
        {label}
        <span aria-hidden="true">{value}{unit}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        value={value}
        aria-valuetext={unit && `${value} ${unit === "px" ? "pixels" : "percent"}`}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
      />
    </label>
  );
}

export function FontPlayground() {
  const [text, setText] = useState(SAMPLE);
  const [settings, setSettings] = useState(DEFAULTS);
  const [autoSize, setAutoSize] = useState<number | null>(null);
  const editor = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const surface = editor.current;
    if (!surface) return;

    const observer = new ResizeObserver(([entry]) => {
      const size = Math.round(entry.contentRect.width * 0.116);
      setAutoSize(Math.max(34, Math.min(size, DEFAULT_SIZE)));
    });
    observer.observe(surface);
    return () => observer.disconnect();
  }, []);

  function setSetting<Key extends keyof Settings>(key: Key, value: Settings[Key]) {
    setSettings((current) => ({ ...current, [key]: value }));
  }

  function reset() {
    setText(SAMPLE);
    setSettings(DEFAULTS);
  }

  const { weight, spacing, align, slanted } = settings;
  const size = settings.size ?? autoSize;
  const namedWeight = Object.hasOwn(FONT_WEIGHT_NAMES, weight);
  const editorStyle = {
    "--sample-size": size === null ? undefined : `${size}px`,
    fontWeight: weight,
    letterSpacing: `${spacing / 100}em`,
    textAlign: align,
  } as CSSProperties;

  return (
    <section id="playground" aria-labelledby="playground-title" className={s.section}>
      <h2 id="playground-title" className={pageStyles.visuallyHidden}>Type playground</h2>
      <div className={s.toolbar}>
        <div className={s.options}>
          <label className={s.preset}>
            <span className={pageStyles.visuallyHidden}>Weight preset</span>
            <select value={namedWeight ? weight : "custom"} onChange={(event) => setSetting("weight", Number(event.currentTarget.value))}>
              {!namedWeight && <option value="custom" disabled>Custom {weight}</option>}
              {Object.entries(FONT_WEIGHT_NAMES).map(([value, name]) => (
                <option value={value} key={value}>{name}</option>
              ))}
            </select>
            <ChevronDown aria-hidden="true" />
          </label>
          <fieldset className={s.alignment}>
            <legend className={pageStyles.visuallyHidden}>Text alignment</legend>
            {ALIGNMENTS.map(({ value, label, Icon }) => (
              <label key={value} title={label} className={s.alignOption}>
                <input
                  className={pageStyles.visuallyHidden}
                  type="radio"
                  name="playground-alignment"
                  aria-label={label}
                  checked={align === value}
                  onChange={() => setSetting("align", value)}
                />
                <Icon aria-hidden="true" />
              </label>
            ))}
          </fieldset>
          <button type="button" className={s.action} aria-pressed={slanted} onClick={() => setSetting("slanted", !slanted)}>
            <Italic aria-hidden="true" />
            Slanted
          </button>
        </div>
        <div className={s.ranges}>
          <RangeControl label="Weight" min={100} max={900} value={weight} onChange={(value) => setSetting("weight", value)} />
          <RangeControl label="Size" min={MIN_SIZE} max={MAX_SIZE} value={size ?? DEFAULT_SIZE} unit="px" onChange={(value) => setSetting("size", value)} />
          <RangeControl label="Spacing" min={-12} max={12} value={spacing} unit="%" onChange={(value) => setSetting("spacing", value)} />
        </div>
        <button type="button" className={s.action} onClick={reset}>
          <RotateCcw aria-hidden="true" />
          Reset
        </button>
      </div>
      <div className={s.editor} ref={editor} style={editorStyle} data-slanted={slanted}>
        <div aria-hidden="true" className={s.guides} />
        <div aria-hidden="true" className={s.mirror}>{text + "\u200b"}</div>
        <textarea
          className={s.input}
          aria-label="Sample text"
          placeholder="Type here"
          value={text}
          rows={2}
          spellCheck={false}
          onChange={(event) => setText(event.currentTarget.value)}
        />
      </div>
    </section>
  );
}
