import type { Metadata } from "next";
import { Fragment, type CSSProperties, type ReactNode } from "react";
import { ArrowDownToLine } from "lucide-react";
import { preload } from "react-dom";

import { Wordmark } from "@/components/Wordmark";
import { MarketingFooter } from "@/components/home/MarketingFooter";
import { FontInstallation } from "./FontInstallation";
import { FontPlayground } from "./FontPlayground";
import { FontWeightProvider, FontWeightSelector } from "./FontWeightSelector";
import { GlyphInspector } from "./GlyphInspector";
import { SpecimenMotion } from "./SpecimenMotion";
import s from "./page.module.css";

export const metadata: Metadata = {
  title: "Carbon Sans Variable - Carbon",
  description:
    "Carbon Sans Variable is an upright variable sans from 100 to 900. Free under the SIL Open Font License.",
};

const DIR = "/fonts/carbon-sans-variable";
const WOFF2 = `${DIR}/CarbonSansVariable.woff2`;
const ZIP = `${DIR}/CarbonSansVariable.zip`;

/// Each viewBox is trimmed to the painted bounds, so the mark's ink fills its
/// box and matches the text's cap height (.71em) exactly.
const WEIGHTS_MARK = (
  <svg viewBox="0 0 20 20" fill="currentColor">
    <rect x="0" y="0" width="3" height="20" rx="1" />
    <rect x="5.5" y="0" width="5" height="20" rx="1" />
    <rect x="13" y="0" width="7" height="20" rx="1" />
  </svg>
);

/// Nucleo Core LetterAGlyph24's A, set inside a rounded-square outline.
const GLYPHS_MARK = (
  <svg viewBox="0 0 20 20" fill="currentColor">
    <rect x="1" y="1" width="18" height="18" rx="4" fill="none" stroke="currentColor" strokeWidth="2" />
    <g transform="translate(4 4) scale(0.5)">
      <path d="M13.1836 2L20.9619 22H18.4014V20.9326L12 4.47168L5.61523 20.8896V22H3.03809L10.8164 2H13.1836Z" />
      <path d="M16.7653 13V15L7.17639 15L7.17639 13L16.7653 13Z" />
    </g>
  </svg>
);

/// Nucleo Core GridOutline24, trimmed from its 24 canvas to the 2–22 it paints.
const SETS_MARK = (
  <svg viewBox="2 2 20 20" fill="none" stroke="currentColor" strokeWidth="2">
    <rect x="3" y="3" width="7" height="7" rx="1" />
    <rect x="3" y="14" width="7" height="7" rx="1" />
    <rect x="14" y="3" width="7" height="7" rx="1" />
    <rect x="14" y="14" width="7" height="7" rx="1" />
  </svg>
);

/// Counted from the font file: fvar instances, glyph order, GSUB ss01–ss11,
/// and encoded characters whose Unicode Script is Latin or Cyrillic. The CJK
/// rows count the ideographs and kana in Carbon Sans JP, SC and TC, as
/// scripts/carbon-sans-cjk.py prints them.
const STATS: { name: string; value: number; icon: ReactNode }[] = [
  { name: "Weights", value: 9, icon: WEIGHTS_MARK },
  { name: "Glyphs", value: 975, icon: GLYPHS_MARK },
  { name: "Stylistic sets", value: 11, icon: SETS_MARK },
  { name: "Latin characters", value: 356, icon: <span className={s.letterMark}>A</span> },
  { name: "Cyrillic characters", value: 134, icon: <span className={s.letterMark}>Б</span> },
  { name: "Japanese", value: 13945, icon: <span lang="ja" className={s.letterMark}>あ</span> },
  { name: "Simplified Chinese", value: 28103, icon: <span lang="zh-Hans" className={s.letterMark}>汉</span> },
  { name: "Traditional Chinese", value: 17958, icon: <span lang="zh-Hant" className={s.letterMark}>漢</span> },
];

/// Han unification gives these one code point each and three shapes, which is
/// why the CJK families are three.
const CJK = [
  {
    family: "Carbon Sans JP",
    lang: "ja",
    name: "Japanese",
    sample: "いろはにほへと ちりぬるを わかよたれそ つねならむ",
  },
  {
    family: "Carbon Sans SC",
    lang: "zh-Hans",
    name: "Simplified Chinese",
    sample: "天地玄黄，宇宙洪荒。日月盈昃，辰宿列张。",
  },
  {
    family: "Carbon Sans TC",
    lang: "zh-Hant",
    name: "Traditional Chinese",
    sample: "天地玄黃，宇宙洪荒。日月盈昃，辰宿列張。",
  },
];
const CJK_ZIP = `${DIR}/CarbonSansCJK.zip`;

const SPECIMENS = [
  { name: "Thin", weight: 100 },
  { name: "Regular", weight: 400 },
  { name: "Bold", weight: 700 },
  { name: "Black", weight: 900 },
];

/// Measured on the outlines of H, x and p/q. Only x-height moves with weight,
/// so its value comes from the stylesheet, keyed to the checked weight.
const GUIDES = [
  { name: "Cap height", at: "710", label: "710" },
  { name: "x-height", at: "var(--xh)", label: null },
  { name: "Baseline", at: "0", label: "0" },
  { name: "Descender", at: "-150", label: "−150" },
];

export default function FontPage() {
  preload(WOFF2, { as: "font", type: "font/woff2", crossOrigin: "anonymous" });

  return (
    <FontWeightProvider>
      <header className={s.header}>
        <a href="/" aria-label="Carbon home" className={s.mark}>
          <Wordmark className={s.wordmark} />
        </a>

        <FontWeightSelector name="weight" label="Weight" />

        <a href={ZIP} download aria-label="Download Carbon Sans Variable, ZIP, 159 KB" className={s.download}>
          Download
          <ArrowDownToLine aria-hidden="true" className={s.downloadIcon} />
        </a>
      </header>

      <main>
        <div className={s.hero}>
          <p className={s.label}>
            <span className={s.newPill}>New</span>
            Carbon Sans Variable
          </p>

          <h1 className={s.display}>
            <span className={s.word}>Carbon.</span>
            <span aria-hidden="true">
              {GUIDES.map((g) => (
                <span key={g.name} className={s.guide} style={{ "--at": g.at } as CSSProperties}>
                  <span className={s.guideLabel}>
                    {g.name}
                    <b className={g.label ? s.chip : `${s.chip} ${s.xValue}`}>{g.label}</b>
                  </span>
                </span>
              ))}
            </span>
          </h1>

          <dl className={s.legend}>
            {GUIDES.map((g) => (
              <div key={g.name}>
                <dt>{g.name}</dt>
                <dd className={g.label ? s.chip : `${s.chip} ${s.xValue}`}>{g.label}</dd>
              </div>
            ))}
          </dl>
        </div>

        <section aria-labelledby="stats-title" className={s.stats}>
          <h2 id="stats-title" className={s.visuallyHidden}>The family in numbers</h2>
          <dl className={s.visuallyHidden}>
            {STATS.map((stat) => (
              <Fragment key={stat.name}>
                <dt>{stat.name}</dt>
                <dd>{stat.value}</dd>
              </Fragment>
            ))}
          </dl>
          {/* Three real columns, so each is one box to select; the dl above is what is read. */}
          <div aria-hidden="true" className={s.statGrid}>
            <div className={s.statMarks}>
              {STATS.map((stat) => <span key={stat.name}>{stat.icon}</span>)}
            </div>
            <div className={s.statNames}>
              {STATS.map((stat) => <span key={stat.name}>{stat.name}</span>)}
            </div>
            <div className={s.statValues}>
              {STATS.map((stat) => <span key={stat.name}>{stat.value.toLocaleString("en-US")}</span>)}
            </div>
          </div>
        </section>

        <section aria-labelledby="weights-title" className={s.specimens}>
          <h2 id="weights-title" className={s.visuallyHidden}>The letter a in four weights</h2>
          <SpecimenMotion className={s.tiles}>
            {/* One pair of rules per row of tiles; the second only shows two-up. */}
            <div aria-hidden="true" className={s.rules} data-rules />
            <div aria-hidden="true" className={s.rules} />
            {SPECIMENS.map((sp) => (
              <figure
                key={sp.weight}
                className={s.tile}
                style={{ "--tw": sp.weight } as CSSProperties}
              >
                <div aria-hidden="true" className={s.plate} data-plate data-weight={sp.weight}>
                  <span className={s.glyph}>a</span>
                  <span className={s.lens}>
                    <span className={s.lensView}>
                      <span className={`${s.lensRule} ${s.lensXLine}`} />
                      <span className={`${s.lensRule} ${s.lensBaseLine}`} />
                      <span className={`${s.glyph} ${s.lensOutline}`}>a</span>
                    </span>
                  </span>
                  <span className={s.sweep}>
                    <span className={s.sweepLine} />
                  </span>
                </div>
                <figcaption className={s.tileLabel}>
                  {sp.name}
                  <span>{sp.weight}</span>
                </figcaption>
              </figure>
            ))}
          </SpecimenMotion>

          <div className={s.copy}>
            <div className={s.notes}>
              <p>
                We&rsquo;ve developed Carbon, a typeface specifically designed for{" "}
                <strong>designers</strong> and <strong>developers</strong>. We wanted a monospace
                version that prioritized <strong>readability</strong> and{" "}
                <strong>seamlessly integrated</strong> into design and coding environments.
              </p>
              <p>
                That brief carries through <strong>nine named weights</strong>, from Thin to Black.
                The same letterforms can stay quiet in a toolbar or take up more room in a headline,
                all from <strong>one variable font</strong>.
              </p>
            </div>
            <div className={s.notes}>
              <p>
                Carbon follows the principles behind everything we make:{" "}
                <strong>simplicity</strong>, <strong>minimalism</strong>, and{" "}
                <strong>speed</strong>. It takes its cue from the <strong>Bauhaus</strong>, where
                form follows function and nothing is there for show.
              </p>
              <p>
                With <strong>precision</strong>, <strong>clarity</strong>, and{" "}
                <strong>functionality</strong> at its core, Carbon enhances the visual experience of
                designers and developers, empowering them to effectively communicate their ideas.
              </p>
            </div>
            <p className={s.statement}>
              Carbon truly represents the design and coding spirit we want to embody.
            </p>
          </div>
        </section>

        <section aria-labelledby="cjk-title" className={s.cjk}>
          <div className={s.cjkIntro}>
            <h2 id="cjk-title">Japanese and Chinese</h2>
            <p>
              Carbon Sans JP, SC and TC carry Japanese, Simplified Chinese and Traditional Chinese
              at the same <strong>nine weights</strong>. Each keeps its own
              shapes, so <strong>直骨角</strong> is drawn three ways.
            </p>
          </div>
          <div className={s.cjkGrid}>
            {CJK.map((c) => (
              <figure key={c.family} lang={c.lang} className={s.cjkTile} style={{ fontFamily: `"${c.family}", var(--carbon-font)` }}>
                <span aria-hidden="true" className={s.cjkGlyphs}>直骨角</span>
                <p className={s.cjkSample}>{c.sample}</p>
                <figcaption lang="en" className={s.cjkLabel}>
                  {c.family}
                  <span>{c.name}</span>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>

        <GlyphInspector />
        <FontPlayground />
        <FontInstallation assetDirectory={DIR} zip={ZIP} cjkZip={CJK_ZIP} />
      </main>
      <MarketingFooter />
    </FontWeightProvider>
  );
}
