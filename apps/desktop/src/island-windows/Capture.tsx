import { useEffect, useRef, useState } from "react";
import { invoke, listen } from "@/lib/transport";

type Shot = { data: string; width: number; height: number };
type Point = { x: number; y: number };
type Rect = Point & { width: number; height: number };
type Stroke = { points: Point[]; box: boolean };

const rectangle = (a: Point, b: Point): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });

export default function Capture() {
  const [shot, setShot] = useState<Shot | null>(null);
  const [crop, setCrop] = useState<Rect | null>(null);
  const [tool, setTool] = useState<"select" | "draw" | "box">("select");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const start = useRef<Point | null>(null);
  const strokes = useRef<Stroke[]>([]);
  const active = useRef<Stroke | null>(null);

  useEffect(() => {
    let disposed = false;
    const load = async () => {
      try {
        const next = await invoke<Shot>("island_capture_image");
        if (disposed) return;
        strokes.current = [];
        active.current = null;
        setCrop(null);
        setTool("select");
        setError("");
        setShot(next);
      } catch (err) { if (!disposed) setError(String(err)); }
    };
    const attached = listen("island-capture", () => { void load(); });
    const cleared = listen("island-capture-clear", () => { setShot(null); strokes.current = []; });
    void Promise.all([attached, cleared]).then(() => invoke("island_panel", { action: "capture_ready" })).catch(err => setError(String(err)));
    return () => { disposed = true; void attached.then(off => off()); void cleared.then(off => off()); };
  }, []);

  async function cancel() {
    await invoke("island_capture_cancel");
    setShot(null);
    strokes.current = [];
  }

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); void cancel(); }
      if (event.key === "Enter" && crop) { event.preventDefault(); void save(); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  function paint() {
    const context = canvas.current?.getContext("2d");
    if (!context || !shot) return;
    context.clearRect(0, 0, shot.width, shot.height);
    context.lineWidth = Math.max(3, shot.width / 1800 * 3);
    context.lineJoin = "round";
    context.lineCap = "round";
    context.strokeStyle = "#ff4949";
    for (const stroke of [...strokes.current, ...(active.current ? [active.current] : [])]) {
      if (!stroke.points.length) continue;
      context.beginPath();
      if (stroke.box) {
        const rect = rectangle(stroke.points[0], stroke.points.at(-1)!);
        context.rect(rect.x, rect.y, rect.width, rect.height);
      } else {
        context.moveTo(stroke.points[0].x, stroke.points[0].y);
        for (const point of stroke.points.slice(1)) context.lineTo(point.x, point.y);
      }
      context.stroke();
    }
  }

  function point(event: React.PointerEvent): Point {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(shot!.width, (event.clientX - rect.left) / rect.width * shot!.width)),
      y: Math.max(0, Math.min(shot!.height, (event.clientY - rect.top) / rect.height * shot!.height)),
    };
  }

  async function save() {
    if (!shot || !crop || !image.current || saving || crop.width < 2 || crop.height < 2) return;
    setSaving(true);
    try {
      const output = document.createElement("canvas");
      output.width = Math.round(crop.width);
      output.height = Math.round(crop.height);
      const context = output.getContext("2d")!;
      context.drawImage(image.current, crop.x, crop.y, crop.width, crop.height, 0, 0, output.width, output.height);
      if (canvas.current) context.drawImage(canvas.current, crop.x, crop.y, crop.width, crop.height, 0, 0, output.width, output.height);
      await invoke("island_capture_save", { png: output.toDataURL("image/png").split(",")[1] });
      setShot(null);
      strokes.current = [];
    } catch (err) { setError(String(err)); }
    finally { setSaving(false); }
  }

  return <main className="island-capture">
    {shot && <>
      <img ref={image} className="capture-desktop" src={`data:image/png;base64,${shot.data}`} alt="Your desktop" draggable={false} />
      <canvas ref={canvas} width={shot.width} height={shot.height} className="capture-drawing"
        onPointerDown={event => {
          if (event.button !== 0 || saving) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          start.current = point(event);
          if (tool !== "select") active.current = { box: tool === "box", points: [start.current] };
        }}
        onPointerMove={event => {
          if (!start.current) return;
          const next = point(event);
          if (tool === "select") setCrop(rectangle(start.current, next));
          else if (active.current) { active.current.points.push(next); paint(); }
        }}
        onPointerUp={event => {
          if (!start.current) return;
          if (tool === "select") {
            const rect = rectangle(start.current, point(event));
            setCrop(rect.width >= 2 && rect.height >= 2 ? rect : null);
          } else if (active.current) {
            strokes.current.push(active.current);
            active.current = null;
            paint();
          }
          start.current = null;
        }} />
      {crop && <div className="capture-selection" style={{ left: `${crop.x / shot.width * 100}%`, top: `${crop.y / shot.height * 100}%`, width: `${crop.width / shot.width * 100}%`, height: `${crop.height / shot.height * 100}%` }} />}
    </>}
    <div className="capture-toolbar">
      <strong>{crop ? "Annotate your capture" : "Drag to select a region"}</strong>
      {crop && <>
        <button aria-pressed={tool === "select"} onClick={() => setTool("select")}>Select</button>
        <button aria-pressed={tool === "draw"} onClick={() => setTool("draw")}>Draw</button>
        <button aria-pressed={tool === "box"} onClick={() => setTool("box")}>Rectangle</button>
        <button onClick={() => { strokes.current.pop(); paint(); }}>Undo</button>
        <button className="island-primary" disabled={saving} onClick={() => void save()}>{saving ? "Attaching…" : "Attach capture"}</button>
      </>}
      <button disabled={saving} onClick={() => void cancel()}>Cancel <kbd>Esc</kbd></button>
      {error && <span role="alert">{error}</span>}
    </div>
  </main>;
}
