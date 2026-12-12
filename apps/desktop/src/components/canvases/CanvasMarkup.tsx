import { useCanvasWindowPart } from "@/lib/canvasWindow";
import { useContext, useRef, useState, useSyncExternalStore } from "react";
import type { Change } from "./CanvasTheme";
import type { AnnotationRect } from "@/types/events";
import { CanvasCommentTarget } from "@/lib/canvasChat";
import { initialView, type CanvasCamera, type View } from "./canvasCamera";
import { commentThreadText, type CommentPin, type Page } from "./document";

import "./markup.css";

const ink = "#168bf0";

export type Snapshot = (board: HTMLElement, view: View, page: Page, rect: AnnotationRect, pin?: CommentPin) => Promise<string>;

export function drawMarkup(background: HTMLCanvasElement, view: View, page: Page, rect: AnnotationRect, pin?: CommentPin) {
  const x = view.x - rect.x, y = view.y - rect.y;
  const image = document.createElement("canvas");
  image.width = background.width;
  image.height = background.height;
  const ctx = image.getContext("2d");
  if (!ctx) throw Error("Could not capture this part of the canvas.");
  ctx.drawImage(background, 0, 0);
  ctx.translate(x, y);
  ctx.scale(view.zoom, view.zoom);
  ctx.fillStyle = ctx.strokeStyle = ink;
  ctx.lineWidth = 3;
  ctx.lineCap = ctx.lineJoin = "round";
  for (const { points } of page.strokes ?? []) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const point of points) ctx.lineTo(...point);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(...points[0], 1.5, 0, 2 * Math.PI);
    ctx.fill();
  }
  if (pin) {
    ctx.beginPath();
    ctx.arc(pin.x, pin.y, 5 / view.zoom, 0, 2 * Math.PI);
    ctx.fill();
    ctx.strokeStyle = "white";
    ctx.lineWidth = 1.5 / view.zoom;
    ctx.stroke();
  }
  return image.toDataURL("image/png").split(",")[1];
}

export function CanvasMarkup({
  reference, capture, change, readOnly = false,
  page,
  camera,
}: {
  change: Change;
  reference: boolean;
  readOnly?: boolean;
  capture: Snapshot;
  page: Page;
  camera: Pick<CanvasCamera, "get" | "subscribe">;
}) {
  const target = useContext(CanvasCommentTarget);
  const overlay = useRef<HTMLDivElement>(null);
  const [selection, setPin] = useState<string | null>(null);
  const locked = useRef(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState("");
  const [showResolved, setShowResolved] = useState(false);
  const [reply, setReply] = useState("");
  const visible = (p: CommentPin) => showResolved || p.status !== "resolved";
  const pin = page.comments?.find(p => p.id === selection && visible(p));
  const update = (id: string, edit: (p: CommentPin) => CommentPin) => change(doc => ({
    ...doc, pages: doc.pages.map(p => p.id !== page.id ? p : {
      ...p, comments: p.comments?.map(c => c.id === id ? edit(c) : c),
    }),
  }));
  const hasMarkup = page.strokes?.length || page.comments?.length;
  const view = useSyncExternalStore(camera.subscribe, hasMarkup ? camera.get : () => initialView);
  async function sendThread(id: string) {
    const pin = page.comments?.find(p => p.id === id);
    if (!pin || !target || !overlay.current) throw Error("Open the page containing this comment.");
    if (locked.current) throw Error("A comment is already being sent.");
    if (!pin.text.trim() && !pin.replies?.length) throw Error("Enter comment text before sending.");
    const board = overlay.current.parentElement!;
    const width = Math.min(800, board.clientWidth), height = Math.min(600, board.clientHeight);
    const rect = { x: view.x + pin.x * view.zoom - width / 2, y: view.y + pin.y * view.zoom - height / 2, width, height };
    locked.current = true;
    setSendError("");
    setSending(true);
    try {
      await target.send(
        commentThreadText(pin) + "\n\nPage: " + page.name + " (" + Math.round(pin.x) + ", " + Math.round(pin.y) + ")",
        () => capture(board, view, page, rect, pin),
      );
    } finally {
      locked.current = false;
      setSending(false);
    }
  }
  useCanvasWindowPart("markup", ({command}) => {
    if (command.group !== "comment") throw Error("Unknown comment action.");
    return sendThread(command.args.id);
  }, !reference);
  const left = (x: number) => view.x + view.zoom * x;
  const top = (y: number) => view.y + view.zoom * y;
  return (
    <div ref={overlay} className="ce-markup">
      <svg className="ce-ink" aria-hidden="true">
        <g
          transform={`translate(${view.x} ${view.y}) scale(${view.zoom})`}
          fill={ink}
          stroke={ink}
          strokeWidth={3}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {page.strokes?.map((s) =>
            s.points.length === 1 ? (
              <circle key={s.id} cx={s.points[0][0]} cy={s.points[0][1]} r={1.5} stroke="none" />
            ) : (
              <polyline key={s.id} points={s.points.join(" ")} fill="none" />
            ),
          )}
        </g>
      </svg>
      {page.comments?.some(p => p.status === "resolved") && (
        <button type="button" className="ce-resolved-toggle" aria-pressed={showResolved}
          onPointerDown={e => e.stopPropagation()} onClick={() => setShowResolved(!showResolved)}>
          {showResolved ? "Hide resolved" : "Show resolved"}
        </button>
      )}
      {(page.comments ?? []).map((p, i) => visible(p) && (
        <button
          key={p.id}
          type="button"
          className="ce-comment-pin" data-resolved={p.status === "resolved"}
          aria-label={`${p.status === "resolved" ? "Resolved" : "Open"} comment ${i + 1}, ${p.replies?.length ?? 0} ${p.replies?.length === 1 ? "reply" : "replies"}. ${p.text}`}
          style={{ left: left(p.x), top: top(p.y) }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => {
            if (!locked.current) {
              setReply("");
              setSendError("");
              setPin(pin?.id === p.id ? null : p.id);
            }
          }}
        >
          {p.status === "resolved" ? "✓" : i + 1}{!!p.replies?.length && <sup>{p.replies.length}</sup>}
        </button>
      ))}
      {pin && (
        <div
          className="ce-comment-box"
          aria-label="Canvas comment"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            left: `clamp(4px, ${left(pin.x) + 37}px, 100% - min(290px, 100% - 8px) - 4px)`,
            top: `clamp(4px, ${top(pin.y) - 31}px, 100% - min(240px, 100% - 8px))`,
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setPin(null);
            }
          }}
        >
          <strong>{pin.status === "resolved" ? "Resolved" : "Open"} thread</strong>
          {[pin, ...(pin.replies ?? [])].map((m, i) => <div key={i}>
            <small>{m.author === "user" ? "You" : m.author ?? "Unknown author"}
              {m.timestamp && <> · <time dateTime={m.timestamp}>{new Date(m.timestamp).toLocaleString()}</time></>}
            </small>
            <p>{m.text}</p>
          </div>)}
          <form onSubmit={e => {
            e.preventDefault();
            if (readOnly || !reply.trim()) return;
            const message = { author: "user", text: reply.trim(), timestamp: new Date().toISOString() };
            update(pin.id, p => ({ ...p, replies: [...(p.replies ?? []), message] }));
            setReply("");
          }}>
            <input disabled={readOnly} aria-label="Reply to thread" placeholder="Write a reply" value={reply} onChange={e => setReply(e.target.value)} />
            <button disabled={readOnly || !reply.trim()}>Reply</button>
          </form>
          {target && <button type="button" disabled={sending} onClick={() => {
            void sendThread(pin.id).catch(e => setSendError(String(e)));
          }}>{sending ? "Sending…" : "Send thread to chat"}</button>}
          {sendError && <p role="alert">{sendError}</p>}
          <button className="ce-thread-status" disabled={readOnly} type="button" onClick={() => update(pin.id, p => ({
            ...p, status: p.status === "resolved" ? "open" : "resolved",
          }))}>{pin.status === "resolved" ? "Reopen" : "Resolve"}</button>
        </div>
      )}
    </div>
  );
}
