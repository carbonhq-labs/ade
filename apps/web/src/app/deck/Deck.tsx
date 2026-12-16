"use client";

import { ArrowLeft, ArrowRight, Maximize, Minimize, Printer } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Wordmark } from "@/components/Wordmark";
import { SLIDES } from "./slides";
import styles from "./deck.module.css";

const WIDTH = 1600;
const HEIGHT = 900;

/// Reads the slide number from `#12`, one-based, so a link can open any slide.
function slideFromHash() {
  const n = Number.parseInt(window.location.hash.slice(1), 10);
  return Number.isFinite(n) ? Math.min(Math.max(n - 1, 0), SLIDES.length - 1) : 0;
}

/// The business plan deck: fixed 1600×900 slides scaled to the window, one on
/// screen at a time. Printing lays every slide out on its own page.
export function Deck() {
  const [index, setIndex] = useState(0);
  const [scale, setScale] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);
  const stage = useRef<HTMLDivElement>(null);

  const go = useCallback((next: number) => {
    const clamped = Math.min(Math.max(next, 0), SLIDES.length - 1);
    setIndex(clamped);
    history.replaceState(null, "", `#${clamped + 1}`);
  }, []);

  useEffect(() => {
    setIndex(slideFromHash());
    const onHash = () => setIndex(slideFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useLayoutEffect(() => {
    const host = stage.current;
    if (!host) return;
    // contentRect leaves the stage's padding out, so the slide keeps its margin.
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setScale(Math.min(width / WIDTH, height / HEIGHT));
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (["ArrowRight", "PageDown", " ", "Enter"].includes(event.key)) go(index + 1);
      else if (["ArrowLeft", "PageUp", "Backspace"].includes(event.key)) go(index - 1);
      else if (event.key === "Home") go(0);
      else if (event.key === "End") go(SLIDES.length - 1);
      else if (event.key === "f") toggleFullscreen();
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, index]);

  useEffect(() => {
    const onChange = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const current = SLIDES[index];
  const chapters = [...new Set(SLIDES.map((s) => s.chapter))];

  return (
    <div className={styles.deck} data-fullscreen={fullscreen || undefined}>
      <header className={styles.bar}>
        <a href="/" className={styles.brand} aria-label="Carbon home"><Wordmark /></a>
        <span className={styles.barLabel}>Business plan · December 2026 · Confidential</span>
        <span className={styles.count}>{String(index + 1).padStart(2, "0")} / {SLIDES.length}</span>
      </header>

      <div className={styles.stage} ref={stage}>
        <div className={styles.frame} style={{ width: WIDTH * scale, height: HEIGHT * scale }}>
          {SLIDES.map((slide, i) => (
            <section key={slide.id} className={styles.slide} data-active={i === index || undefined}
              aria-hidden={i !== index} aria-label={`${i + 1}. ${slide.chapter}`}
              style={{ "--scale": scale } as React.CSSProperties}>
              <div className={styles.slideHead}>
                <span>{slide.chapter}</span>
                <span>{String(i + 1).padStart(2, "0")}</span>
              </div>
              {slide.render()}
            </section>
          ))}
        </div>
      </div>

      <footer className={styles.bar}>
        <nav className={styles.rail} aria-label="Chapters">
          {chapters.map((chapter) => {
            const first = SLIDES.findIndex((s) => s.chapter === chapter);
            const span = SLIDES.filter((s) => s.chapter === chapter).length;
            const on = current.chapter === chapter;
            return (
              <button key={chapter} type="button" className={styles.chapter} data-on={on || undefined}
                style={{ flexGrow: span }} onClick={() => go(first)}>
                <span className={styles.ticks}>
                  {Array.from({ length: span }, (_, k) => (
                    <i key={k} data-done={first + k <= index || undefined} />
                  ))}
                </span>
                <span className={styles.chapterName}>{chapter}</span>
              </button>
            );
          })}
        </nav>
        <div className={styles.controls}>
          <button type="button" className={styles.control} onClick={() => window.print()} aria-label="Print or save as PDF">
            <Printer />
          </button>
          <button type="button" className={styles.control} onClick={toggleFullscreen}
            aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}>
            <span className={styles.swap}>
              <span className={styles.swapIcon} data-on={fullscreen || undefined}><Minimize /></span>
              <span className={styles.swapIcon} data-on={!fullscreen || undefined}><Maximize /></span>
            </span>
          </button>
          <button type="button" className={styles.control} onClick={() => go(index - 1)} disabled={index === 0}
            aria-label="Previous slide"><ArrowLeft /></button>
          <button type="button" className={styles.control} onClick={() => go(index + 1)}
            disabled={index === SLIDES.length - 1} aria-label="Next slide"><ArrowRight /></button>
        </div>
      </footer>
    </div>
  );
}

function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen?.();
}
