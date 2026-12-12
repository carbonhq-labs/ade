"use client";

import { createContext, useContext, useState, type CSSProperties, type ReactNode } from "react";

import { DOTTED_GUIDE } from "./dottedGuide";
import { FONT_WEIGHT_NAMES } from "./fontWeights";
import s from "./page.module.css";

const WEIGHTS = [100, 400, 500, 700, 900] as const;
const guideStyle = {
  "--dotted-guide-opacity": DOTTED_GUIDE.opacity,
  "--dotted-guide-start": `${DOTTED_GUIDE.fadeStart * 100}%`,
  "--dotted-guide-end": `${DOTTED_GUIDE.fadeEnd * 100}%`,
  "--dotted-guide-dash": `${DOTTED_GUIDE.dash}px`,
  "--dotted-guide-gap": `${DOTTED_GUIDE.gap}px`,
} as CSSProperties;

export type FontWeight = (typeof WEIGHTS)[number];

const WeightContext = createContext<{
  weight: FontWeight;
  setWeight: (weight: FontWeight) => void;
} | null>(null);

export function FontWeightProvider({ children }: { children: ReactNode }) {
  const [weight, setWeight] = useState<FontWeight>(400);

  return (
    <WeightContext.Provider value={{ weight, setWeight }}>
      <div className={s.page} style={guideStyle}>{children}</div>
    </WeightContext.Provider>
  );
}

export function useFontWeight() {
  const context = useContext(WeightContext);
  if (!context) throw new Error("Font weight controls need a FontWeightProvider.");
  return context;
}

export function FontWeightSelector({ name, label }: { name: string; label: string }) {
  const { weight, setWeight } = useFontWeight();

  return (
    <fieldset className={s.weights}>
      <legend className={s.visuallyHidden}>{label}</legend>
      {WEIGHTS.map((value) => (
        <label key={value} className={s.weight}>
          <input
            type="radio"
            name={name}
            value={value}
            checked={weight === value}
            onChange={() => setWeight(value)}
            className={s.visuallyHidden}
          />
          {FONT_WEIGHT_NAMES[value]}
        </label>
      ))}
    </fieldset>
  );
}
