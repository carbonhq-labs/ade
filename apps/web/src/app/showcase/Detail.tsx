"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Card } from "@/lib/showcase";
import s from "./showcase.module.css";

const EASE = "cubic-bezier(0.65, 0, 0.35, 1)";
const BIG = "text-[clamp(24px,3.8vw,68px)] leading-none font-medium tracking-[-0.035em]";

/// A project opened large: its screenshot grows out of the tile at `from`, and
/// the live site loads over it where the site lets itself be framed.
export function Detail({ card, from, onClose }: { card: Card; from: DOMRect; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const shot = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const closing = useRef(false);
  const [scale, setScale] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [live, setLive] = useState(card.frame);

  /// Runs the opening one way or the other; the tile's rect is where the
  /// screenshot starts or ends.
  const play = useCallback(
    (direction: "normal" | "reverse") => {
      const el = shot.current!;
      const to = el.getBoundingClientRect();
      const duration = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 520;
      const options = { duration, easing: EASE, direction, fill: "both" as const };
      for (const part of root.current!.querySelectorAll("[data-fade]")) {
        part.animate([{ opacity: 0 }, { opacity: 1 }], options);
      }
      return el.animate(
        [
          {
            transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`,
            borderRadius: "28px",
          },
          { transform: "none", borderRadius: "0px" },
        ],
        options,
      );
    },
    [from],
  );

  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    setLive(false);
    play("reverse").finished.then(onClose, onClose);
  }, [onClose, play]);

  useLayoutEffect(() => {
    play("normal");
    const el = shot.current!;
    const observer = new ResizeObserver(() => setScale(el.clientWidth / 1440));
    observer.observe(el);
    return () => observer.disconnect();
  }, [play]);

  useEffect(() => {
    const before = document.activeElement;
    back.current?.focus({ preventScroll: true });
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    addEventListener("keydown", keys);
    return () => {
      removeEventListener("keydown", keys);
      if (before instanceof HTMLElement) before.focus({ preventScroll: true });
    };
  }, [close]);

  return (
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label={card.name}
      className="fixed inset-0 z-[60] flex flex-col p-[clamp(12px,1.5vw,36px)] pb-0"
    >
      <div data-fade className="absolute inset-0 bg-white" />
      <div className={`${s.panel} relative flex min-h-0 flex-1 items-center justify-center`}>
        <div data-fade className="absolute inset-0 overflow-hidden rounded-[clamp(16px,2vw,30px)] bg-[#f0f0f1]">
          <div className={s.grain} />
        </div>
        <div ref={shot} className={s.shot}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={card.image} alt={`${card.name}, a screenshot`} draggable={false} />
          {live && scale > 0 && (
            <iframe
              src={card.url}
              title={card.name}
              // No top navigation: a framed site must not be able to leave the showcase.
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              referrerPolicy="origin"
              onLoad={() => setLoaded(true)}
              style={{ transform: `scale(${scale})`, opacity: loaded ? 1 : 0 }}
            />
          )}
        </div>
      </div>
      <div data-fade className="relative flex items-end justify-between gap-6 px-[clamp(4px,0.8vw,20px)] py-[clamp(12px,1.5vw,26px)]">
        <button
          ref={back}
          type="button"
          onClick={close}
          className={`${BIG} cursor-pointer text-[#a3a3a5] transition-colors outline-none hover:text-[#0c0c0e] focus-visible:text-[#0c0c0e]`}
        >
          All projects
        </button>
        <div className="flex min-w-0 flex-col items-end gap-[0.5em] text-[clamp(13px,1.1vw,16px)]">
          <p className="max-w-full truncate leading-5 tracking-[-0.01em] text-[#8a8a8a]">
            <span className="text-[#0c0c0e]">{card.name}</span>
            {card.credit && ` by ${card.credit}`}
          </p>
          <a
            href={card.url}
            target="_blank"
            rel="noopener noreferrer"
            className={`${BIG} inline-flex items-center gap-[0.22em] whitespace-nowrap text-[#0c0c0e]`}
          >
            Visit site
            <svg aria-hidden viewBox="0 0 24 24" className="size-[0.82em]" fill="none" stroke="currentColor" strokeWidth="2.4">
              <path d="M5 19 19 5M8 5h11v11" />
            </svg>
          </a>
        </div>
      </div>
    </div>
  );
}
