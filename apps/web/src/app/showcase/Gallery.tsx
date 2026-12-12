"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Card } from "@/lib/showcase";
import { AddProject } from "./AddProject";
import { Detail } from "./Detail";
import s from "./showcase.module.css";

type Cell = { key: string; col: number; row: number };

const mod = (n: number, m: number) => ((n % m) + m) % m;

/// Tile size and spacing for a window, and the radius of the dome the grid is
/// drawn on the inside of.
function metrics(w: number, h: number) {
  const tileH = Math.min(300, Math.max(140, h * 0.23));
  const tileW = tileH * 1.6;
  return { tileW, tileH, pitchX: tileW * 1.24, pitchY: tileH * 1.34, radius: Math.max(w, h) * 1.7 };
}

/// The draggable, endless grid. It wraps, so any number of projects fills it.
export function Gallery({ initial }: { initial: Card[] }) {
  const [cards, setCards] = useState(initial);
  const [canAdd, setCanAdd] = useState(false);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<{ card: Card; from: DOMRect } | null>(null);
  const [cells, setCells] = useState<Cell[]>([]);
  const stage = useRef<HTMLDivElement>(null);
  const tiles = useRef(new Map<string, HTMLElement>());
  const view = useRef({ x: 0, y: 0, vx: 0, vy: 0, w: 0, h: 0, range: "", frame: 0 });
  const drag = useRef<{ id: number; x: number; y: number; moved: number; at: number } | null>(null);

  useEffect(() => {
    fetch("/api/showcase", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return;
        const { projects, open } = (await response.json()) as { projects: Card[]; open: boolean };
        if (projects.length) setCards(projects);
        setCanAdd(open);
      })
      .catch(() => {});
  }, []);

  /// Moves every mounted tile to where the view puts it.
  const place = useCallback(() => {
    const v = view.current;
    const m = metrics(v.w, v.h);
    for (const [key, el] of tiles.current) {
      const [col, row] = key.split(":").map(Number);
      const x = col * m.pitchX + (mod(row, 2) ? m.pitchX / 2 : 0) - v.x;
      const y = row * m.pitchY - v.y;
      // Seen from inside a dome: a tile away from the centre comes forward and
      // turns to face it, so its outer edge is the nearer one.
      const z = ((x * x + y * y) / (2 * m.radius)) * 0.9;
      el.style.transform = `translate3d(${x}px,${y}px,${z}px) rotateY(${-x / m.radius}rad) rotateX(${y / m.radius}rad)`;
    }
  }, []);

  /// Mounts the cells the view covers, then places them.
  const draw = useCallback(() => {
    const v = view.current;
    if (!v.w) return;
    const m = metrics(v.w, v.h);
    const c0 = Math.floor((v.x - v.w / 2 - m.tileW) / m.pitchX) - 1;
    const c1 = Math.ceil((v.x + v.w / 2 + m.tileW) / m.pitchX);
    const r0 = Math.floor((v.y - v.h / 2 - m.tileH) / m.pitchY);
    const r1 = Math.ceil((v.y + v.h / 2 + m.tileH) / m.pitchY);
    const range = `${c0},${c1},${r0},${r1}`;
    if (range !== v.range) {
      v.range = range;
      const next: Cell[] = [];
      for (let row = r0; row <= r1; row++) {
        for (let col = c0; col <= c1; col++) next.push({ key: `${col}:${row}`, col, row });
      }
      setCells(next);
    }
    place();
  }, [place]);

  // New tiles mount without a transform; place them before they paint.
  useLayoutEffect(place, [cells, place]);

  useLayoutEffect(() => {
    const el = stage.current!;
    const measure = () => {
      const v = view.current;
      v.w = el.clientWidth;
      v.h = el.clientHeight;
      const m = metrics(v.w, v.h);
      el.style.setProperty("--tile-w", `${m.tileW}px`);
      el.style.setProperty("--tile-h", `${m.tileH}px`);
      draw();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [draw]);

  const glide = useCallback(() => {
    const v = view.current;
    cancelAnimationFrame(v.frame);
    const step = () => {
      v.x += v.vx;
      v.y += v.vy;
      v.vx *= 0.94;
      v.vy *= 0.94;
      draw();
      if (Math.abs(v.vx) + Math.abs(v.vy) > 0.1) v.frame = requestAnimationFrame(step);
    };
    v.frame = requestAnimationFrame(step);
  }, [draw]);

  useEffect(() => {
    const el = stage.current!;
    // Not passive: a horizontal wheel would otherwise swipe the page back.
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const v = view.current;
      cancelAnimationFrame(v.frame);
      v.x += event.deltaX;
      v.y += event.deltaY;
      draw();
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", wheel);
      cancelAnimationFrame(view.current.frame);
    };
  }, [draw]);

  const busy = open !== null || adding;
  useEffect(() => {
    if (busy) return;
    const keys = (event: KeyboardEvent) => {
      const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!step || event.metaKey || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      view.current.vx = step[0] * 14;
      view.current.vy = step[1] * 14;
      glide();
    };
    addEventListener("keydown", keys);
    return () => removeEventListener("keydown", keys);
  }, [busy, glide]);

  const stride = Math.max(1, Math.round(cards.length * 0.38));
  const cardAt = (cell: Cell) => cards[mod(cell.col + cell.row * stride, cards.length)];

  return (
    <>
      <div
        ref={stage}
        className={s.stage}
        inert={busy}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          cancelAnimationFrame(view.current.frame);
          view.current.vx = view.current.vy = 0;
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: 0, at: event.timeStamp };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const d = drag.current;
          if (!d || d.id !== event.pointerId) return;
          const dx = event.clientX - d.x;
          const dy = event.clientY - d.y;
          const v = view.current;
          v.x -= dx;
          v.y -= dy;
          v.vx = v.vx * 0.5 - dx * 0.5;
          v.vy = v.vy * 0.5 - dy * 0.5;
          d.moved += Math.abs(dx) + Math.abs(dy);
          d.x = event.clientX;
          d.y = event.clientY;
          d.at = event.timeStamp;
          if (d.moved > 6) event.currentTarget.dataset.dragging = "";
          draw();
        }}
        onPointerUp={(event) => {
          const d = drag.current;
          if (!d || d.id !== event.pointerId) return;
          drag.current = null;
          delete event.currentTarget.dataset.dragging;
          if (d.moved <= 6) {
            const tile = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-card]");
            const card = cards.find((c) => c.id === tile?.dataset.card);
            if (tile && card) setOpen({ card, from: tile.getBoundingClientRect() });
          } else if (event.timeStamp - d.at < 80 && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
            glide();
          }
        }}
        onPointerCancel={(event) => {
          drag.current = null;
          delete event.currentTarget.dataset.dragging;
        }}
      >
        {cells.map((cell) => {
          const card = cardAt(cell);
          return (
            <div
              key={cell.key}
              data-card={card.id}
              className={s.tile}
              ref={(el) => {
                if (el) tiles.current.set(cell.key, el);
                else tiles.current.delete(cell.key);
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={card.image} alt="" draggable={false} decoding="async" />
            </div>
          );
        })}
      </div>
      <div aria-hidden className={s.grain} />

      {/* The grid repeats and is drawn for the eye; this is the same list once. */}
      <ul className="sr-only" inert={busy}>
        {cards.map((card) => (
          <li key={card.id}>
            <button
              type="button"
              onClick={() => {
                const { innerWidth: w, innerHeight: h } = window;
                setOpen({ card, from: new DOMRect(w / 2 - 80, h / 2 - 50, 160, 100) });
              }}
            >
              Open {card.name}
            </button>
          </li>
        ))}
      </ul>

      <div
        inert={busy}
        className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-between gap-4 p-[clamp(16px,2.4vw,32px)] max-sm:justify-center"
      >
        <p className="rounded-full bg-white/70 px-4 py-2.5 text-[14px] leading-5 tracking-[-0.01em] text-[#5c5c5c] backdrop-blur-md max-sm:hidden">
          <span className="text-[#0c0c0e]">Built with Carbon.</span> Drag to explore, click to open.
        </p>
        {canAdd && (
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="pointer-events-auto inline-flex h-11 cursor-pointer items-center rounded-full bg-[#0e0e0e] px-5 text-[15px] leading-none font-medium text-white shadow-[inset_0_-1px_0_rgb(0_0_0/24%),0_2px_6px_rgb(0_0_0/20%)] transition-transform active:scale-[0.96]"
          >
            Add your project
          </button>
        )}
      </div>

      {open && <Detail card={open.card} from={open.from} onClose={() => setOpen(null)} />}
      {adding && <AddProject onClose={() => setAdding(false)} />}
    </>
  );
}
