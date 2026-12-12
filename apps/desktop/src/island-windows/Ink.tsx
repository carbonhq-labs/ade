import { useEffect, useRef, useState } from "react";
import { invoke, listen, listenLocalRequest } from "@/lib/transport";

type Point = { x: number; y: number };
type Stroke = { id: string; points: Point[] };
type Size = { width: number; height: number };
type Shot = Size & { data: string };

export default function Ink() {
  const [size, setSize] = useState<Size>({ width: 1, height: 1 });
  const [error, setError] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const drawing = useRef<Stroke | null>(null);
  const cut = useRef<Promise<unknown> | null>(null);
  const busy = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const generation = useRef(0);

  function paint() {
    const surface = canvas.current;
    const context = surface?.getContext("2d");
    if (!surface || !context) return;
    context.clearRect(0, 0, surface.width, surface.height);
    context.strokeStyle = "#ff4949";
    context.lineWidth = Math.max(3, window.devicePixelRatio * 3);
    context.lineCap = "round";
    context.lineJoin = "round";
    for (const stroke of [...strokes.current, ...(drawing.current ? [drawing.current] : [])]) {
      if (!stroke.points.length) continue;
      context.beginPath();
      context.moveTo(stroke.points[0].x, stroke.points[0].y);
      for (const point of stroke.points.slice(1)) context.lineTo(point.x, point.y);
      context.stroke();
    }
  }

  async function flush() {
    if (timer.current) clearTimeout(timer.current);
    if (busy.current) await busy.current;
    if (drawing.current) { strokes.current.push(drawing.current); drawing.current = null; }
    if (!strokes.current.length || !canvas.current) return;
    const claimed = [...strokes.current];
    const epoch = generation.current;
    const words = cut.current;
    cut.current = null;
    const work = (async () => {
      const points = claimed.flatMap(stroke => stroke.points);
      const padding = 160 * window.devicePixelRatio;
      const minX = Math.max(0, Math.min(...points.map(point => point.x)) - padding);
      const minY = Math.max(0, Math.min(...points.map(point => point.y)) - padding);
      const maxX = Math.min(canvas.current!.width, Math.max(...points.map(point => point.x)) + padding);
      const maxY = Math.min(canvas.current!.height, Math.max(...points.map(point => point.y)) + padding);
      const crop = { x: Math.floor(minX), y: Math.floor(minY), width: Math.ceil(maxX - minX), height: Math.ceil(maxY - minY) };
      const shot = await invoke<Shot>("island_ink_snapshot");
      const image = new Image();
      image.src = `data:image/png;base64,${shot.data}`;
      await image.decode();
      if (epoch !== generation.current) return;
      const output = document.createElement("canvas");
      output.width = crop.width;
      output.height = crop.height;
      const context = output.getContext("2d")!;
      context.drawImage(image, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
      context.strokeStyle = "#ff4949";
      context.lineWidth = Math.max(3, window.devicePixelRatio * 3);
      context.lineCap = "round";
      context.lineJoin = "round";
      for (const stroke of claimed) {
        context.beginPath();
        context.moveTo(stroke.points[0].x - crop.x, stroke.points[0].y - crop.y);
        for (const point of stroke.points.slice(1)) context.lineTo(point.x - crop.x, point.y - crop.y);
        context.stroke();
      }
      await words;
      if (epoch !== generation.current) return;
      await invoke("island_ink_save", { png: output.toDataURL("image/png").split(",")[1] });
      const ids = new Set(claimed.map(stroke => stroke.id));
      strokes.current = strokes.current.filter(stroke => !ids.has(stroke.id));
      paint();
      setError("");
    })();
    busy.current = work;
    try { await work; }
    finally { if (busy.current === work) busy.current = null; }
  }

  useEffect(() => {
    const clear = () => {
      generation.current++;
      if (timer.current) clearTimeout(timer.current);
      strokes.current = [];
      drawing.current = null;
      cut.current = null;
      paint();
    };
    const start = listen<Size>("island-ink-start", ({ payload }) => { clear(); setSize(payload); setError(""); });
    const reset = listen("island-ink-clear", clear);
    const stop = listenLocalRequest("island-ink-flush", flush);
    void Promise.all([start, reset, stop]).then(() => invoke("island_panel", { action: "ink_ready" }));
    return () => { clear(); for (const subscription of [start, reset, stop]) void subscription.then(off => off()); };
  }, []);

  function point(event: React.PointerEvent): Point {
    const bounds = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - bounds.left) / bounds.width * size.width, y: (event.clientY - bounds.top) / bounds.height * size.height };
  }

  return <main className="island-ink">
    <canvas ref={canvas} width={size.width} height={size.height}
      onPointerDown={event => {
        if (event.button !== 0 || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        if (timer.current) clearTimeout(timer.current);
        void invoke("island_panel", { action: "ink_drawing" });
        if (!cut.current) cut.current = invoke("island_dictation", { cmd: "cut_transcription" }).catch(() => {});
        drawing.current = { id: crypto.randomUUID(), points: [point(event)] };
      }}
      onPointerMove={event => {
        if (!drawing.current) return;
        drawing.current.points.push(point(event));
        paint();
      }}
      onPointerUp={() => {
        if (drawing.current) { strokes.current.push(drawing.current); drawing.current = null; }
        void invoke("island_panel", { action: "ink_idle" });
        timer.current = setTimeout(() => { void flush().catch(err => setError(String(err))); }, 1500);
      }} />
    <div className="island-ink-hint">{error || "Hold Shift to draw while dictating. Pause to attach the marked region."}</div>
  </main>;
}
