"use client";

import { Play } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { FONT_WEIGHT_NAMES } from "../font/fontWeights";
import { films, formatDay, dayOf, type Chapter } from "./data";
import styles from "./evolution.module.css";

/// Lays a page out at `width` CSS pixels and scales it down to fit its box, so a
/// desktop site or a 600px email reads as itself inside a smaller card.
export function ScaledFrame({ width, children, label }: { width: number; children: ReactNode; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ scale: 0, height: 0 });

  useLayoutEffect(() => {
    const element = box.current!;
    const measure = () => {
      const scale = element.clientWidth / width;
      setSize({ scale, height: element.clientHeight / scale });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);

  return (
    <div ref={box} className={styles.scaled} role="group" aria-label={label}>
      {size.scale > 0 && (
        <div style={{ width, height: size.height, transform: `scale(${size.scale})` }}>{children}</div>
      )}
    </div>
  );
}

type Shot = { src: string; date: string; alt: string };

/// Two screenshots of one page stacked, with a slider revealing the older one.
export function Compare({ before, after }: { before: Shot; after: Shot }) {
  const [reveal, setReveal] = useState(50);
  return (
    <div className={styles.compare} style={{ "--reveal": `${reveal}%` } as React.CSSProperties}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={after.src} alt={after.alt} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={before.src} alt={before.alt} className={styles.before} />
      <span className={styles.compareTag} data-side="before">{shortDay(before.date)}</span>
      <span className={styles.compareTag} data-side="after">{shortDay(after.date)}</span>
      <span className={styles.compareLine} aria-hidden />
      <input type="range" min={0} max={100} value={reveal} onChange={(event) => setReveal(Number(event.target.value))}
        aria-label={`Show more of the ${formatDay(dayOf(before.date), "long")} homepage`} />
    </div>
  );
}

function shortDay(date: string) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" });
}

/// Discord's mark, from simple-icons; lucide carries no brand logos.
export function DiscordLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z" />
    </svg>
  );
}

/// A wall of posters; picking one shows it large beside the wall.
export function PosterWall({ posters, cards }: {
  posters: { title: string; src: string }[];
  cards: { title: string; src: string }[];
}) {
  const [selected, setSelected] = useState(0);
  const poster = posters[selected];
  return (
    <div className={styles.posters}>
      <figure className={styles.posterLarge}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={poster.src} alt={`Carbon Sans poster ${selected + 1}: ${poster.title}`} />
        <figcaption aria-live="polite">{String(selected + 1).padStart(2, "0")} / {poster.title}</figcaption>
      </figure>
      <div className={styles.posterSide}>
        <ul className={styles.posterGrid} aria-label="Carbon Sans posters">
          {posters.map(({ title, src }, index) => (
            <li key={src}>
              <button type="button" aria-pressed={selected === index} aria-label={title} onClick={() => setSelected(index)}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt="" loading="lazy" />
              </button>
            </li>
          ))}
        </ul>
        <h3>Share cards</h3>
        <ul className={styles.shareCards}>
          {cards.map(({ title, src }) => (
            <li key={src}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={src} alt={`${title} share card`} loading="lazy" />
              <span>{title}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function ChapterSlide({ chapter }: { chapter: Chapter }) {
  const { src, alt, landscape } = chapter.art;
  return (
    <div className={styles.split} data-wide-media={landscape ? true : undefined}>
      <div className={styles.copy}>
        <p className={styles.eyebrow}>{chapter.eyebrow}</p>
        <h2>{chapter.title}</h2>
        <p className={styles.lede}>{chapter.lede}</p>
        <Timeline items={chapter.items} />
      </div>
      <figure className={landscape ? styles.screenshot : styles.art}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={alt} width={landscape?.width} height={landscape?.height} loading="lazy" />
      </figure>
    </div>
  );
}

export function Timeline({ items }: { items: { date: string; text: string }[] }) {
  return (
    <ol className={styles.shipped}>
      {items.map(({ date, text }) => (
        <li key={date + text}>
          <time dateTime={date}>{formatDay(dayOf(date))}</time>
          <span>{text}</span>
        </li>
      ))}
    </ol>
  );
}

/// Carbon Sans at one weight, picked on a slider across its whole axis. The
/// site loads the variable file with a 100–900 range, so any step renders.
export function FontSpecimen({ stats }: { stats: { name: string; value: string }[] }) {
  const [weight, setWeight] = useState(400);
  const named = FONT_WEIGHT_NAMES[Math.round(weight / 100) * 100 as keyof typeof FONT_WEIGHT_NAMES];
  return (
    <div className={styles.specimen} style={{ "--weight": weight } as React.CSSProperties}>
      <p className={styles.specimenGlyphs} aria-hidden>Aa</p>
      <p className={styles.specimenLine}>Your agents. One place to build.</p>
      <label className={styles.weight}>
        <span>{named} · {weight}</span>
        <input type="range" min={100} max={900} step={10} value={weight}
          onChange={(event) => setWeight(Number(event.target.value))} aria-label="Carbon Sans weight" />
      </label>
      <dl>
        {stats.map(({ name, value }) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
      </dl>
    </div>
  );
}

const series = [...new Set(films.map((film) => film.series))];

/// One player and a list beside it. Only the chosen film loads; the rest are posters.
export function FilmGallery({ active }: { active: boolean }) {
  const [selected, setSelected] = useState(0);
  const [autoplay, setAutoplay] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const film = films[selected];

  useEffect(() => {
    if (!active) player.current?.pause();
  }, [active]);

  return (
    <div className={styles.films}>
      <figure className={styles.player}>
        <video ref={player} key={film.slug} src={`/evolution/films/${film.slug}.mp4`}
          poster={`/evolution/films/${film.slug}.jpg`} controls playsInline preload="none" autoPlay={autoplay} />
        <figcaption aria-live="polite">
          <strong>{film.title}</strong>
          <span>{film.series} · {film.length} · {formatDay(dayOf(film.date))}</span>
        </figcaption>
      </figure>
      <div className={styles.reel}>
        {series.map((name) => (
          <section key={name} aria-label={name}>
            <h3>{name}</h3>
            <ul>
              {films.map((item, index) => item.series === name && (
                <li key={item.slug}>
                  <button type="button" aria-pressed={selected === index}
                    onClick={() => { setAutoplay(true); setSelected(index); }}>
                    <span className={styles.thumb}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={`/evolution/films/${item.slug}.jpg`} alt="" loading="lazy" />
                      <Play aria-hidden="true" />
                    </span>
                    <span className={styles.reelText}>
                      <strong>{item.title}</strong>
                      <span>{item.length}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
