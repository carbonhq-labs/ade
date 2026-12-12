import { useRef, useState, type MutableRefObject } from "react";
import { createRoot } from "react-dom/client";
import { CanvasEditor } from "@/components/canvases/sdk/CanvasEditor";
import type { CanvasSdkApi } from "@/components/canvases/sdk/parts";
import { newLayer } from "@/components/canvases/document";
import { openCanvasDocument } from "@/components/canvases/useCanvasDocument";
import { parsePath, type Point } from "@/components/canvases/vectorPath";
import { networkOf } from "@/components/canvases/vectorNetwork";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "./ThemeBar";
import "../App.css";

const file = { project: "/demo", folder: "", name: "Vector drawing" };
function shape(x: number, y: number, d: string, w: number, h: number, color: string) {
  const layer = newLayer("Vector", "page-1", null, x, y);
  layer.path = { d, width: w, height: h, fillRule: "nonzero" };
  Object.assign(layer.style, { width: w + "px", height: h + "px" });
  layer.effects[0].fields.color = color;
  return layer;
}
const rotated = shape(50, 150, "M0 0 L96 0 L96 64 L0 64 Z", 96, 64, "#9c8af2");
rotated.style.rotate = "30deg";
// Two squares crossing, for Paint to split into faces.
const crossing = shape(300, 150, "M0 0 L60 0 L60 60 L0 60 Z M30 30 L90 30 L90 90 L30 90 Z", 90, 90, "#e8a33d");
const seed = [rotated, shape(200, 155, "M0 52 C0 26 52 26 52 0 L52 52 Z", 52, 52, "#72b9a1"), crossing];
const initial = {
  version: 1,
  pages: [{ id: "page-1", name: "Page 1", background: "#292929" }],
  elements: seed,
  tokens: [],
};
let saved = JSON.stringify(initial);
Object.assign(window, {
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
  __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    invoke: async (outer: string, args: Record<string, unknown>) => {
      const cmd = outer === "server_invoke" ? args.cmd : outer;
      if (cmd === "read_canvas_document") return saved;
      if (cmd === "save_canvas_document")
        saved = String(((args.args ?? args) as Record<string, unknown>).content);
      return cmd === "list_servers" ? [] : null;
    },
  },
});
const session = openCanvasDocument(file);
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 25));
async function run(report: (line: string) => void, api: CanvasSdkApi) {
  // At 100% from the board's corner, canvas units are board pixels.
  api.viewport.setViewport({ x: 0, y: 0, zoom: 1 });
  await tick();
  const board = document.querySelector<HTMLElement>(".cs-board")!;
  const rect = board.getBoundingClientRect();
  const xy = (x: number, y: number) => ({ x: rect.left + x, y: rect.top + y });
  const key = async (key: string, init: KeyboardEventInit = {}) => {
    board.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
    await tick();
  };
  await key("Escape");
  session.change((d) => ({ ...d, elements: seed }));
  await tick();
  // The board listens for mouse events beside pointer ones, so each press sends both.
  const pointer = (type: string, p: Point, target: Element = board) => {
    for (const kind of [type, type.replace("pointer", "mouse")]) {
      const Kind = kind.startsWith("pointer") ? PointerEvent : MouseEvent;
      target.dispatchEvent(new Kind(kind, {
        pointerId: 55, pointerType: "mouse", isPrimary: true, button: 0, buttons: kind.endsWith("up") ? 0 : 1,
        clientX: p.x, clientY: p.y, bubbles: true, cancelable: true, composed: true,
      }));
    }
  };
  const drag = async (a: Point, b = a, target: Element = board) => {
    pointer("pointerdown", a, target);
    await tick();
    pointer("pointermove", b, target);
    // A frame between move and up, as a hand gives one: the preview has to paint and then give way.
    await tick();
    pointer("pointerup", b, target);
    target.dispatchEvent(new MouseEvent("click", { clientX: b.x, clientY: b.y, bubbles: true, cancelable: true }));
    await tick();
  };
  const shapeAtEnd = () => session.get().doc!.elements.at(-1)!;
  const check = (ok: boolean, title: string) => {
    report((ok ? "PASS " : "FAIL ") + title);
    if (!ok) throw Error(title);
  };
  await key("p");
  await drag(xy(22, 52));
  await drag(xy(55, 25), xy(68, 25));
  await drag(xy(98, 52), xy(98, 65));
  await drag(xy(50, 87));
  await drag(xy(22, 52));
  let path = parsePath(shapeAtEnd().path!.d)[0];
  check(
    path.closed && path.points.length === 4 && path.points[1].out !== null && path.points[2].in !== null,
    "Closed Pen · four points, two curves",
  );
  await key("p");
  await drag(xy(125, 50));
  await drag(xy(172, 90));
  await key("Enter");
  path = parsePath(shapeAtEnd().path!.d)[0];
  check(
    !path.closed && path.points.length === 2 && !shapeAtEnd().effects.some((e) => e.kind === "Fill"),
    "Open Pen · Enter",
  );
  const openId = shapeAtEnd().id,
    originalD = shapeAtEnd().path!.d;
  await key("Enter");
  await key("p");
  const endpoint = document.querySelector<SVGCircleElement>('circle[data-vpoint="1"]')!;
  const r = endpoint.getBoundingClientRect(),
    endPoint = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  await drag(endPoint, endPoint, endpoint);
  await drag(xy(182, 62));
  await key("Enter");
  check(
    shapeAtEnd().id === openId && parsePath(shapeAtEnd().path!.d)[0].points.length === 3,
    "Continue open endpoint",
  );
  await key("z", { metaKey: true });
  check(shapeAtEnd().id === openId && shapeAtEnd().path!.d === originalD, "Undo continuation in one step");
  await key("P", { shiftKey: true });
  for (let i = 0; i <= 40; i++) {
    const a = (i * Math.PI) / 20;
    pointer(i ? "pointermove" : "pointerdown", xy(220 + 22 * Math.cos(a), 65 + 22 * Math.sin(a)));
  }
  pointer("pointerup", xy(242, 65));
  await tick();
  path = parsePath(shapeAtEnd().path!.d)[0];
  check(
    path.closed &&
      path.points.some((p) => p.out !== null) &&
      shapeAtEnd().effects.some((e) => e.fields.width === "2px"),
    "Pencil · closed fitted curve",
  );

  const layer = (id = rotated.id) => session.get().doc!.elements.find((l) => l.id === id)!;
  const net = (id = rotated.id) => networkOf(layer(id).path!);
  const pts = () => parsePath(layer().path!.d)[0].points;
  const screen = (p: Point, id = rotated.id) =>
    new DOMPoint(p.x, p.y).matrixTransform(
      document.querySelector<SVGSVGElement>(`[data-layer="${id}"] svg`)!.getScreenCTM()!,
    );
  const elem = (selector: string) => document.querySelector<SVGGraphicsElement>(selector)!;
  const at = (i: number) => elem(`circle[data-vpoint="${i}"]`);
  const middle = (s: number) => {
    const seg = elem(`[data-vseg="${s}"]`) as SVGPathElement;
    return { seg, p: seg.getPointAtLength(seg.getTotalLength() / 2) };
  };
  const dbl = async (target: Element, p: Point) => {
    target.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: p.x, clientY: p.y }));
    await tick();
  };
  const press = async (label: string) => {
    document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!.click();
    await tick();
  };
  const field = (label: string) => document.querySelector<HTMLInputElement>(`.cs-inspector input[aria-label="${label}"]`)!;
  const type = async (label: string, value: string) => {
    const input = field(label);
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    input.blur();
    await tick();
  };
  const straight = () => net().segments.findIndex((g) => !g.ta && !g.tb);

  const center = screen({ x: 48, y: 32 });
  await dbl(elem(`[data-layer="${rotated.id}"] path`), center);
  check(!!document.querySelector('[aria-label="Vector edit tools"]'), "Double-click opens point editing with its edit bar");
  const fixed = screen(pts()[2]),
    start = screen(pts()[0]);
  await drag(start, { x: start.x - 15, y: start.y - 8 }, at(0));
  const moved = screen(pts()[0]),
    end = screen(pts()[2]);
  check(
    Math.hypot(end.x - fixed.x, end.y - fixed.y) < 0.1 &&
      Math.hypot(moved.x - start.x + 15, moved.y - start.y + 8) < 0.1,
    "Rotated drag · untouched anchor stays fixed",
  );
  await dbl(at(0), moved);
  check(!!pts()[0].out && !!pts()[0].in, "Corner to smooth");
  const h = screen(pts()[0].out!);
  await drag(h, { x: h.x + 6, y: h.y + 5 }, elem('[data-vhandle="0:a"]'));
  const after = screen(pts()[0].out!);
  check(Math.hypot(after.x - h.x - 6, after.y - h.y - 5) < 0.1, "Handle drag");
  await tick();
  const drawnStroke = elem(`[data-layer="${rotated.id}"] > svg > path:not([data-vfill])`).getAttribute("d");
  const savedPath = session.get().doc!.elements.find((l) => l.id === rotated.id)!.path!.d;
  check(drawnStroke === savedPath, "The stroke draws the edit once the drag ends" + (drawnStroke === savedPath ? "" : ` · drawn ${drawnStroke} · saved ${savedPath}`));
  const inn = pts()[0].in!,
    out = pts()[0].out!,
    p0 = pts()[0];
  check(
    Math.abs(Math.hypot(inn.x - p0.x, inn.y - p0.y) - Math.hypot(out.x - p0.x, out.y - p0.y)) < 0.01,
    "Mirrored handle follows at equal length",
  );
  const mid = middle(1);
  await dbl(mid.seg, screen(mid.p));
  check(pts().length === 5, "Double-click a segment inserts a point");
  await key("Backspace", { shiftKey: true });
  check(pts().length === 4 && parsePath(layer().path!.d)[0].closed, "⇧Delete heals the path");
  await dbl(at(0), screen(pts()[0]));
  check(!pts()[0].out, "Smooth to corner");

  await press("Mirror angle and length");
  check(!!pts()[0].out && !!pts()[0].in && net().vertices[0].mirror === "length", "Inspector mirroring smooths the point");
  await press("No mirroring");
  check(net().vertices[0].mirror === "none", "No mirroring frees the handles");
  await type("X", "120");
  check(field("X").value === "120", "Point X moves the point");
  const v1 = screen(net().vertices[1]);
  await drag(v1, v1, at(1));
  await type("◜", "10");
  check(net().vertices[1].radius === 10 && pts().length === 5, "Corner radius rounds the picked corner");

  await press("Lasso");
  const v2 = screen(net().vertices[2]);
  for (let i = 0; i <= 16; i++) {
    const a = (i * Math.PI) / 8;
    pointer(i ? "pointermove" : "pointerdown", { x: v2.x + 12 * Math.cos(a), y: v2.y + 12 * Math.sin(a) });
  }
  pointer("pointerup", { x: v2.x + 12, y: v2.y });
  await tick();
  check(at(2).getAttribute("fill") !== "white" && at(1).getAttribute("fill") === "white", "Lasso picks the points it circles");

  await press("Bend");
  let s = straight();
  let m = middle(s);
  const bent = screen(m.p);
  await drag(bent, { x: bent.x + 12, y: bent.y + 12 }, m.seg);
  check(!!net().segments[s].ta && !!net().segments[s].tb, "Bend curves a straight segment");

  await press("Cut");
  const before = net();
  s = straight();
  m = middle(s);
  await drag(screen(m.p), screen(m.p), m.seg);
  check(net().vertices.length === before.vertices.length + 2 && !parsePath(layer().path!.d)[0].closed, "Cut opens the path at the press");

  await press("Erase");
  const segments = net().segments.length;
  s = straight();
  m = middle(s);
  const e = screen(m.p);
  await drag({ x: e.x - 14, y: e.y - 14 }, { x: e.x + 14, y: e.y + 14 });
  check(net().segments.length < segments, "Erase removes the segments it crosses");

  await press("Done");
  check(!board.hasAttribute("data-vector-editing"), "Done leaves point editing");

  const box = screen({ x: 45, y: 45 }, crossing.id);
  await dbl(elem(`[data-layer="${crossing.id}"] path`), box);
  await press("Paint");
  const overlap = screen({ x: 45, y: 45 }, crossing.id);
  await drag(overlap, overlap);
  check(
    net(crossing.id).regions.length === 2 && net(crossing.id).vertices.length === 10,
    "Paint splits crossing shapes and clears the face clicked",
  );
  const fill = elem(`[data-layer="${crossing.id}"] svg path[data-vfill]`).getAttribute("d");
  check(!!fill && fill !== layer(crossing.id).path!.d, "The fill draws its regions, not the stroked path");
  await drag(overlap, overlap);
  check(net(crossing.id).regions.length === 3, "Paint fills the face again");
  await key("Escape");

  // A zoom that settles redraws the layers at the new scale: their compositing hint drops for a
  // frame, which is all a screenshot cannot show, since a capture always draws afresh.
  // Watched rather than timed: a throttled pane runs timers late and frames not at all.
  const layers = document.querySelector<HTMLElement>(".cs-layers")!;
  const seen: string[] = [];
  const watch = new MutationObserver(() => seen.push(layers.style.willChange));
  watch.observe(layers, { attributes: true, attributeFilter: ["style"] });
  api.viewport.setViewport({ x: 0, y: 0, zoom: 6 });
  for (let i = 0; i < 100 && !(seen.includes("auto") && seen.at(-1) === ""); i++) await tick();
  watch.disconnect();
  check(seen.includes("auto") && layers.style.willChange === "", "A settled zoom redraws the layers at the new scale");
  api.viewport.setViewport({ x: 0, y: 0, zoom: 1 });
}
function Demo() {
  const [lines, setLines] = useState<string[]>([]),
    [busy, setBusy] = useState(false);
  const api = useRef<CanvasSdkApi | null>(null) as MutableRefObject<CanvasSdkApi | null>;
  return (
    <TooltipProvider>
      <div className="app-shell flex h-screen flex-col bg-background">
        <div className="flex items-center gap-4 p-2">
          <button
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setLines([]);
              try {
                await run((s) => setLines((l) => [...l, s]), api.current!);
              } catch (e) {
                setLines((l) => [...l, String(e)]);
              } finally {
                setBusy(false);
              }
            }}
          >
            Run drawing check
          </button>
          <div className="[&>div]:static [&>div]:flex-row [&>div]:items-center">
            <DemoThemeBar />
          </div>
        </div>
        <div className="min-h-0 flex flex-1">
          <CanvasEditor rememberView={false} apiRef={api} file={file} projects={[]} collapsed />
        </div>
        <output className="flex flex-wrap gap-x-4 p-2 text-xs">
          {lines.map((l, i) => (
            <span key={i}>{l}</span>
          ))}
        </output>
      </div>
    </TooltipProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Demo />);
