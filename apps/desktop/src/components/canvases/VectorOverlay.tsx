import { IS_WINDOWS } from "@/lib/platform";
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useSyncExternalStore,
  type Ref,
  type PointerEvent as PE,
} from "react";
import { type Layer } from "./document";
import type { CanvasSession } from "./useCanvasDocument";
import { initialView, type CanvasCamera } from "./canvasCamera";
import type { ShapeTool } from "./shapeTools";
import { pathBounds, serializePath, type Point, type Subpath } from "./vectorPath";
import { anchor, drawnVector, length, networkLayer, rotate, snap, sub } from "./vectorEdit";
import { placeAnchor, shapeAnchor } from "./penTool";
import { pencilFit } from "./pencilFit";
import {
  bend,
  cutSegment,
  deleteVertices,
  detachVertex,
  healVertices,
  nearest,
  networkOf,
  paintAt,
  pathFill,
  pullHandles,
  regionAt,
  removeSegments,
  segmentsAlong,
  setHandle,
  splitSegment,
  toggleSmooth,
  toPath,
  translateVertices,
  type Network,
} from "./vectorNetwork";
import type { EditTool, VectorEditStore } from "./vectorEditState";

/** The tool names the overlay speaks; the SDK editor maps its own onto these. */
const idleView = () => initialView;

export type Tool = "Select" | "Hand" | "Pen" | "Pencil" | "Ask" | ShapeTool | "Frame" | "Rectangle" | "Text";

type Event = PE<HTMLDivElement>;
export type VectorControls = {
  down(e: Event, world: Point, local: Point, parent: string | null, angle: number, hit?: Layer): boolean;
  move(e: Event): void;
  up(e: Event): void;
  cancel(pointer: number): void;
  key(e: React.KeyboardEvent): boolean;
  double(e: React.MouseEvent, layer?: Layer): void;
};
/** A new path being drawn with Pen or Pencil, before it is a layer. */
type Draft = {
  paths: Subpath[];
  index: number;
  parent: string | null;
  origin: Point;
  angle: number;
  pencil: boolean;
};
type Gesture = {
  kind: "pen" | "pencil" | "move" | "handle" | "bend" | "pull" | "chain" | "marquee" | "lasso" | "erase";
  id: number;
  start: Point;
  /** The layer the gesture began on; a selection that moved mid-drag must not take its edit. */
  layer?: string;
  moved?: boolean;
  before?: Network;
  ids?: Set<number>;
  vertex?: number;
  segment?: number;
  end?: "a" | "b";
  t?: number;
  free?: boolean;
  points?: Point[];
  hits?: Set<number>;
  background?: boolean;
  additive?: boolean;
  index?: number;
  closing?: boolean;
};
/** Where Pen in point editing is drawing from: a vertex, or a first point not yet joined to anything. */
type Chain = { from: number | Point; out: Point | null };

const blue = "var(--ce-vector-accent,#0d99ff)";
const grey = "var(--ce-vector-handle,#b3b3b3)";
const red = "var(--ce-vector-erase,#f24822)";
const cursors: Record<EditTool, string> = { move: "", lasso: "crosshair", paint: "cell", bend: "crosshair", cut: "crosshair", erase: "crosshair" };

function segmentPath(net: Network, s: number) {
  const g = net.segments[s],
    a = net.vertices[g.a],
    b = net.vertices[g.b];
  return serializePath([{ closed: false, points: [{ ...a, in: null, out: g.ta }, { ...b, in: g.tb, out: null }] }]);
}
function inPolygon(poly: Point[], p: Point) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i],
      b = poly[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * Pen and Pencil drawing, and Figma-style point editing on a vector's network: points and handles
 * drag, and the edit bar's tools lasso, paint regions, bend, cut and erase. The board hands it
 * presses through `controls` before the layers see them.
 */
export function VectorOverlay({
  controls,
  camera,
  tool,
  setTool,
  selected,
  select,
  session,
  page,
  editing,
  setEditing,
  edit,
}: {
  controls: Ref<VectorControls>;
  camera: Pick<CanvasCamera, "get" | "subscribe">;
  tool: Tool;
  setTool: (tool: Tool) => void;
  selected?: Layer;
  select: (id: string | null) => void;
  session: Pick<CanvasSession, "change">;
  page: string;
  editing: boolean;
  setEditing: (value: boolean, id?: string) => void;
  edit: VectorEditStore;
}) {
  const svg = useRef<SVGSVGElement>(null),
    draft = useRef<Draft | null>(null),
    gesture = useRef<Gesture | null>(null),
    preview = useRef<Network | null>(null),
    cursor = useRef<Point | null>(null),
    chain = useRef<Chain | null>(null),
    hover = useRef<string | null>(null),
    active = useRef<{ s: number; end: "a" | "b" } | null>(null);
  const [, paint] = useReducer((x) => x + 1, 0);
  // Follows the camera only while it draws something. Followed always, each pan step re-rendered it
  // and rewrote its SVG transform, a layout that made WebKit walk every layer on the page (#400).
  const drawing = editing || tool === "Pen" || tool === "Pencil";
  const view = useSyncExternalStore(camera.subscribe, drawing ? camera.get : idleView),
    z = view.zoom;
  const picks = useSyncExternalStore(edit.subscribe, edit.get);
  const net = useMemo(() => (editing && selected?.path ? networkOf(selected.path) : null), [editing, selected?.path]);
  const shown = preview.current ?? net;
  const outline = useMemo(() => (net ? toPath(net) : null), [net]);
  const live = preview.current ? toPath(preview.current) : null;
  const drawn = live ?? outline;
  const mode: EditTool | "pen" = tool === "Pen" ? "pen" : picks.tool;

  useLayoutEffect(() => {
    if (editing) paint();
  }, [selected, editing, view]);
  /** The layer the preview is drawn on, and what its paths held before. */
  const previewed = useRef<{ id: string; paths: SVGPathElement[]; was: (string | null)[] } | null>(null);
  useLayoutEffect(() => {
    const owner = previewed.current;
    // Selection moved mid-drag: the old layer never takes the edit, so it gets its own path back.
    if (owner && owner.id !== selected?.id) {
      owner.paths.forEach((p, i) => owner.was[i] !== null && p.setAttribute("d", owner.was[i]!));
      previewed.current = null;
    }
    if (!selected?.path || (!live && !previewed.current)) return;
    // The attribute, not the CSS `d` property, which Safari does not support. Strokes follow the
    // network's path and fills its regions; the hit path for open subpaths is React's alone. Once
    // the preview ends the layer gets its committed path, never the one it had before: restoring
    // that in a cleanup ran after React had drawn the commit and put the old path back over it.
    const graphic = svg.current?.parentElement?.querySelector(`[data-layer="${CSS.escape(selected.id)}"] > svg`);
    const paths = [...(graphic?.querySelectorAll<SVGPathElement>(":scope > path:not([data-vhit])") ?? [])];
    if (live && !previewed.current) previewed.current = { id: selected.id, paths, was: paths.map((p) => p.getAttribute("d")) };
    if (!live) previewed.current = null;
    const fill = live?.fill ?? pathFill(selected.path).d,
      stroke = live?.d ?? selected.path.d;
    for (const p of paths) p.setAttribute("d", p.hasAttribute("data-vfill") ? fill : stroke);
  }, [live?.d, live?.fill, selected]);
  useEffect(() => {
    const board = svg.current?.parentElement;
    if (!board) return;
    board.style.cursor = editing && mode !== "pen" ? cursors[mode] : "";
    return () => {
      board.style.cursor = "";
    };
  }, [editing, mode]);

  const box = () => svg.current!.parentElement!.getBoundingClientRect();
  function frame() {
    const board = svg.current?.parentElement;
    const el = editing && selected?.path && board?.querySelector<HTMLElement>(`[data-layer="${CSS.escape(selected.id)}"]`);
    const graphic = el && el.querySelector<SVGSVGElement>(":scope > svg");
    if (el && graphic && selected?.path) {
      // Built from the drawn box, not getScreenCTM: WebKit leaves CSS transforms on HTML
      // ancestors out of that, and the board zooms with one, so handles sat at 100%.
      let turn = 0;
      for (let n: Element | null = el; n && n !== board; n = n.parentElement)
        if (n.hasAttribute("data-layer")) turn += parseFloat(getComputedStyle(n).rotate) || 0;
      const r = graphic.getBoundingClientRect(),
        b = box();
      // The box on screen is the rotated one; its centre is not, and the size comes from layout.
      const sx = (z * (graphic.clientWidth || el.clientWidth)) / selected.path.width,
        sy = (z * (graphic.clientHeight || el.clientHeight)) / selected.path.height;
      return new DOMMatrix()
        .translate(r.left + r.width / 2 - b.left, r.top + r.height / 2 - b.top)
        .rotate(turn)
        .scale(sx, sy)
        .translate(-selected.path.width / 2, -selected.path.height / 2);
    }
    const g = draft.current;
    return new DOMMatrix()
      .translate(view.x, view.y)
      .scale(z)
      .translate(g?.origin.x ?? 0, g?.origin.y ?? 0)
      .rotate(g?.angle ?? 0);
  }
  const local = (e: { clientX: number; clientY: number }) => {
    const r = box();
    return new DOMPoint(e.clientX - r.left, e.clientY - r.top).matrixTransform(frame().inverse());
  };
  const pick = (vertices: Iterable<number>, segments: Iterable<number> = []) => {
    active.current = null;
    edit.set({ vertices: [...new Set(vertices)], segments: [...new Set(segments)] });
  };
  /** What a drag or a nudge moves: the picked vertices and the ends of the picked segments. */
  const moving = (n: Network) => {
    const { vertices, segments } = edit.get();
    return new Set([...vertices, ...segments.flatMap((s) => (n.segments[s] ? [n.segments[s].a, n.segments[s].b] : []))]);
  };
  function reset() {
    draft.current = null;
    gesture.current = null;
    preview.current = null;
    cursor.current = null;
    chain.current = null;
    hover.current = null;
    paint();
  }
  function leave() {
    reset();
    pick([]);
    setEditing(false);
  }
  function commit(next: Network, group?: string) {
    if (!selected) return;
    const id = selected.id;
    // networkLayer rebases the path on its bounds; a pending Pen chain is in the old units.
    const { x, y } = pathBounds(toPath(next).d),
      c = chain.current,
      shift = (p: Point) => ({ x: p.x - x, y: p.y - y });
    if (c && (x || y)) chain.current = { from: typeof c.from === "number" ? c.from : shift(c.from), out: c.out && shift(c.out) };
    session.change(
      (d) => ({
        ...d,
        elements: d.elements.flatMap((l) => (l.id !== id ? [l] : next.segments.length ? [networkLayer(l, next)] : [])),
      }),
      group,
    );
    if (!next.segments.length) {
      leave();
      select(null);
    }
  }
  function finish(switchBack = true) {
    const g = draft.current;
    if (g) {
      const path = g.paths[g.index];
      if (g.pencil) g.paths[g.index] = pencilFit(path.points, z);
      if (g.paths[g.index].points.length >= 2) {
        const result = drawnVector(page, g.parent, g.paths, g.index, g.pencil);
        session.change((d) => ({ ...d, elements: [...d.elements, result] }));
        select(result.id);
      }
    }
    reset();
    setEditing(false);
    if (switchBack) setTool("Select");
  }
  useEffect(() => {
    if (draft.current && tool !== (draft.current.pencil ? "Pencil" : "Pen")) finish(false);
    if (tool !== "Pen") chain.current = null;
    if (editing && tool !== "Pen" && tool !== "Select") setEditing(false);
  }, [tool]);
  useEffect(() => {
    reset();
    pick([]);
    if (editing) edit.set({ tool: "move" });
  }, [selected?.id, editing]);

  const chainPoint = (c: Chain, n: Network): Point => (typeof c.from === "number" ? n.vertices[c.from] : c.from);
  function move(e: Event) {
    const g = gesture.current;
    if (g && g.id !== e.pointerId) return;
    const p = local(e);
    cursor.current = p;
    const drawing = draft.current;
    if (!g) {
      if (drawing && e.shiftKey) cursor.current = snap(drawing.paths[drawing.index].points.at(-1)!, p);
      else if (chain.current && net && e.shiftKey) cursor.current = snap(chainPoint(chain.current, net), p);
      hover.current = net && mode === "paint" ? regionAt(net, p) : null;
      if (drawing || chain.current || mode === "paint") paint();
      return;
    }
    if (drawing) {
      const pts = drawing.paths[drawing.index].points,
        pt = pts[g.index!];
      if (g.kind === "pencil") {
        if (length(sub(pts.at(-1)!, p)) * z >= 0.5) pts.push(anchor(p));
      } else if (length(sub(g.start, p)) * z > 2) {
        shapeAnchor(pt, p, e.shiftKey, e.altKey);
      }
      paint();
      return;
    }
    if (length(sub(g.start, p)) * z > 2) g.moved = true;
    const next = g.before && structuredClone(g.before);
    if (g.kind === "lasso" || g.kind === "erase") {
      const last = g.points!.at(-1)!;
      g.points!.push(p);
      if (g.kind === "erase" && net) for (const s of segmentsAlong(net, [last, p], 6 / z)) g.hits!.add(s);
    } else if (next && g.moved) {
      if (g.kind === "move") translateVertices(next, g.ids!, sub(e.shiftKey ? snap(g.start, p) : p, g.start));
      else if (g.kind === "handle") {
        const v = next.vertices[next.segments[g.segment!][g.end!]];
        setHandle(next, g.segment!, g.end!, e.shiftKey ? snap(v, p) : p, g.free || e.altKey);
      } else if (g.kind === "bend") bend(next, g.segment!, g.t!, p);
      else if (g.kind === "pull") pullHandles(next, g.vertex!, p);
      else if (g.kind === "chain") {
        // Dragging while placing a point shapes it: the next segment leaves toward the pointer,
        // the one just drawn arrives opposite, unless ⌥ breaks them apart.
        const v = next.vertices[g.vertex!];
        chain.current = { from: g.vertex!, out: { x: p.x, y: p.y } };
        next.segments[g.segment!].tb = e.altKey ? next.segments[g.segment!].tb : { x: 2 * v.x - p.x, y: 2 * v.y - p.y };
        next.vertices[g.vertex!].mirror = e.altKey ? "none" : "length";
      }
      preview.current = next;
    }
    paint();
  }
  useImperativeHandle(controls, () => ({
    down(e, world, position, parent, angle, hit) {
      if (gesture.current) return true;
      const drawingTool = tool === "Pen" || tool === "Pencil";
      if (!editing && !drawingTool) return false;
      const start = (g: Omit<Gesture, "id" | "start">, at: Point) => {
        gesture.current = { id: e.pointerId, start: at, layer: selected?.id, ...g };
        cursor.current = at;
        if (e.currentTarget.hasPointerCapture(e.pointerId) || e.isTrusted) {
          const target = (e.target as Element).closest<SVGElement>("[data-vpoint],[data-vhandle],[data-vseg]");
          (target ?? e.currentTarget).setPointerCapture(e.pointerId);
        }
        paint();
        return true;
      };
      if (!editing || draft.current) {
        const g = (draft.current ??= {
          paths: [{ points: [], closed: false }],
          index: 0,
          parent,
          origin: sub(world, rotate(position, angle)),
          angle,
          pencil: tool === "Pencil",
        });
        const p = local(e);
        const pts = g.paths[g.index].points;
        let index = 0,
          closing = false;
        if (g.pencil) pts.push(anchor(p));
        else ({ index, closing } = placeAnchor(pts, p, z, e.shiftKey));
        return start({ kind: g.pencil ? "pencil" : "pen", index, closing }, p);
      }
      const n = net;
      if (!n || !selected?.path) return false;
      const target = (e.target as Element).closest<SVGElement>("[data-vpoint],[data-vhandle],[data-vseg]");
      const vertex = target?.dataset.vpoint !== undefined ? Number(target.dataset.vpoint) : null;
      const segment = target?.dataset.vseg !== undefined ? Number(target.dataset.vseg) : null;
      const [hs, hend] = target?.dataset.vhandle?.split(":") ?? [];
      const p = local(e);
      const kind: EditTool | "pen" = tool === "Pen" ? "pen" : (IS_WINDOWS ? e.ctrlKey : e.metaKey) && edit.get().tool === "move" ? "bend" : edit.get().tool;
      const own = !hit || hit.id === selected.id || hit.id === selected.parent;
      const inBox = p.x >= 0 && p.y >= 0 && p.x <= selected.path.width && p.y <= selected.path.height;
      if (hs !== undefined && kind !== "cut" && kind !== "erase" && kind !== "paint") {
        active.current = { s: Number(hs), end: hend as "a" | "b" };
        return start({ kind: "handle", before: n, segment: Number(hs), end: hend as "a" | "b", free: e.altKey || kind === "bend" }, p);
      }
      const at = (s: number) => nearest(n, s, p).t;
      switch (kind) {
        case "pen": {
          const c = chain.current;
          const next = structuredClone(n);
          const vertexOf = (from: number | Point) => {
            if (typeof from === "number") return from;
            next.vertices.push({ x: from.x, y: from.y });
            return next.vertices.length - 1;
          };
          if (vertex !== null) {
            if (!c) chain.current = { from: vertex, out: null };
            else {
              // A press on a vertex joins the chain to it and ends the chain, as Figma closes a shape.
              const from = vertexOf(c.from);
              if (from !== vertex) next.segments.push({ a: from, b: vertex, ta: c.out, tb: null });
              chain.current = null;
              commit(next);
              pick([vertex]);
            }
            paint();
            return true;
          }
          if (segment !== null && !c) {
            const m = splitSegment(next, segment, at(segment));
            commit(next);
            pick([m]);
            return true;
          }
          if (!c) {
            chain.current = { from: { x: p.x, y: p.y }, out: null };
            paint();
            return true;
          }
          const placed = e.shiftKey ? snap(chainPoint(c, n), p) : p;
          const from = vertexOf(c.from);
          const v = next.vertices.length;
          next.vertices.push({ x: placed.x, y: placed.y });
          const s = next.segments.length;
          next.segments.push({ a: from, b: v, ta: c.out, tb: null });
          chain.current = { from: v, out: null };
          preview.current = next;
          return start({ kind: "chain", before: next, vertex: v, segment: s }, placed);
        }
        case "paint": {
          const next = paintAt(n, p, selected?.path?.fillRule);
          // Paint splits segments where they cross, which renumbers the points.
          if (next) {
            pick([]);
            commit(next);
          }
          return true;
        }
        case "cut": {
          const next = structuredClone(n);
          if (vertex !== null) {
            const ids = detachVertex(next, vertex);
            commit(next);
            pick(ids);
          } else if (segment !== null) {
            const ids = cutSegment(next, segment, at(segment));
            commit(next);
            pick(ids);
          }
          return true;
        }
        case "erase":
          return start({ kind: "erase", points: [p], hits: segmentsAlong(n, [p], 6 / z) }, p);
        case "bend":
          if (vertex !== null) return start({ kind: "pull", before: n, vertex }, p);
          if (segment !== null) return start({ kind: "bend", before: n, segment, t: at(segment) }, p);
          return start({ kind: "marquee", background: !own, additive: e.shiftKey }, p);
        case "lasso":
        case "move": {
          if (kind === "lasso" && vertex === null && segment === null) return start({ kind: "lasso", points: [p], additive: e.shiftKey }, p);
          // A press on a point or a segment picks it, with Lasso as with Move.
          if (vertex !== null || segment !== null) {
            let vs = new Set(edit.get().vertices),
              ss = new Set(edit.get().segments);
            const has = vertex !== null ? vs.has(vertex) : ss.has(segment!);
            if (e.shiftKey && has) {
              if (vertex !== null) vs.delete(vertex);
              else ss.delete(segment!);
              pick(vs, ss);
              return true;
            }
            if (!has) {
              if (!e.shiftKey) [vs, ss] = [new Set(), new Set()];
              if (vertex !== null) vs.add(vertex);
              else ss.add(segment!);
              pick(vs, ss);
            }
            return start({ kind: "move", before: n, ids: moving(n), vertex: vertex ?? undefined, segment: segment ?? undefined, additive: e.shiftKey }, p);
          }
          if (own && inBox) return start({ kind: "marquee", background: !hit || hit.id !== selected.id, additive: e.shiftKey }, p);
          // A press elsewhere ends point editing and goes on to whatever it landed on.
          leave();
          return false;
        }
      }
      return false;
    },
    move,
    up(e) {
      const g = gesture.current;
      if (!g || g.id !== e.pointerId) return;
      move(e);
      gesture.current = null;
      if (g.kind === "pen" || g.kind === "pencil") {
        if (g.closing) {
          draft.current!.paths[draft.current!.index].closed = true;
          finish();
        } else if (g.kind === "pencil") finish();
        paint();
        return;
      }
      const next = preview.current;
      preview.current = null;
      if (g.layer !== selected?.id) {
        paint();
        return;
      }
      const n = net;
      if (g.kind === "move") {
        if (g.moved && next) commit(next);
        else if (!g.additive) pick(g.vertex !== undefined ? [g.vertex] : [], g.segment !== undefined ? [g.segment] : []);
      } else if (g.kind === "handle" || g.kind === "bend") {
        if (g.moved && next) commit(next);
      } else if (g.kind === "pull") {
        const changed = next ?? structuredClone(g.before!);
        if (!g.moved) toggleSmooth(changed, g.vertex!);
        commit(changed);
        pick([g.vertex!]);
      } else if (g.kind === "chain") {
        commit(next ?? g.before!);
        pick([g.vertex!]);
      } else if (g.kind === "marquee" && n) {
        const matrix = frame(),
          start = matrix.transformPoint(g.start),
          end = matrix.transformPoint(local(e));
        if (g.background && length(sub(start, end)) < 2 && !e.shiftKey) {
          leave();
          setTool("Select");
          select(null);
          return;
        }
        const found = n.vertices.flatMap((v, i) => {
          const q = matrix.transformPoint(v);
          return (q.x - start.x) * (q.x - end.x) <= 0 && (q.y - start.y) * (q.y - end.y) <= 0 ? [i] : [];
        });
        pick(g.additive ? [...edit.get().vertices, ...found] : found, g.additive ? edit.get().segments : []);
      } else if (g.kind === "lasso" && n) {
        const found = g.points!.length > 2 ? n.vertices.flatMap((v, i) => (inPolygon(g.points!, v) ? [i] : [])) : [];
        pick(g.additive ? [...edit.get().vertices, ...found] : found, g.additive ? edit.get().segments : []);
      } else if (g.kind === "erase" && n && g.hits!.size) {
        const changed = structuredClone(n);
        removeSegments(changed, g.hits!);
        commit(changed);
        pick([]);
      }
      paint();
    },
    cancel(pointer) {
      if (gesture.current?.id === pointer) {
        gesture.current = null;
        preview.current = null;
        if (draft.current) reset();
        paint();
      }
    },
    double(e, layer) {
      const target = (e.target as Element).closest<SVGElement>("[data-vpoint],[data-vseg]");
      if (editing && net && target?.dataset.vpoint !== undefined) {
        const v = Number(target.dataset.vpoint),
          next = structuredClone(net);
        toggleSmooth(next, v);
        commit(next);
        pick([v]);
      } else if (editing && net && target?.dataset.vseg !== undefined) {
        const s = Number(target.dataset.vseg),
          next = structuredClone(net);
        const m = splitSegment(next, s, nearest(next, s, local(e)).t);
        commit(next);
        pick([m]);
      } else if (layer?.path && tool === "Select") {
        select(layer.id);
        setEditing(true, layer.id);
      }
    },
    key(e) {
      if ((IS_WINDOWS ? e.metaKey : e.ctrlKey) || e.altKey) return false;
      if (IS_WINDOWS ? e.ctrlKey : e.metaKey) {
        if (!editing || !net || e.key.toLowerCase() !== "a") return false;
        pick(net.vertices.map((_, i) => i));
      } else if (draft.current) {
        if (e.key === "Enter" || e.key === "Escape") finish();
        else if (e.key === "Backspace") {
          const g = draft.current;
          g.paths[g.index].points.pop();
          if (!g.paths[g.index].points.length) reset();
          paint();
        } else return false;
      } else if (editing && net) {
        const { vertices, segments } = edit.get();
        const letter = e.key.toLowerCase();
        if (e.key === "Escape" && chain.current) {
          chain.current = null;
          paint();
        } else if (e.key === "Enter" || e.key === "Escape") {
          leave();
          setTool("Select");
        } else if (e.key === "Backspace" || e.key === "Delete") {
          // Swallowed with nothing picked: passed on, the board deletes the layer being edited.
          if (vertices.length || segments.length) {
            const next = structuredClone(net);
            // ⇧ deletes and heals: the path closes over the gap and keeps its fill.
            if (e.shiftKey) healVertices(next, vertices);
            else deleteVertices(next, vertices, segments);
            pick([]);
            commit(next);
          }
        } else if (e.key.startsWith("Arrow")) {
          const step = e.shiftKey ? 10 : 1,
            screenDelta = {
              x: e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0,
              y: e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0,
            };
          const m = frame();
          const delta = rotate(screenDelta, (-Math.atan2(m.b, m.a) * 180) / Math.PI);
          const ids = moving(net);
          if (ids.size) {
            const next = structuredClone(net);
            translateVertices(next, ids, delta);
            commit(next, "vector-nudge:" + selected?.id + ":" + [...ids].join(","));
          }
        } else if (!e.shiftKey && tool !== "Pen" && (letter === "q" || letter === "b")) {
          edit.set({ tool: letter === "q" ? "lasso" : "paint" });
        } else {
          // V picks Move here and goes on to the board, which picks the Move tool.
          if (letter === "v" && !e.shiftKey) edit.set({ tool: "move" });
          return false;
        }
      } else if (e.key === "Enter" && selected?.path) {
        setTool("Select");
        setEditing(true);
      } else return false;
      e.preventDefault();
      return true;
    },
  }));

  const g = draft.current,
    matrix = svg.current ? frame() : new DOMMatrix(),
    activeDraft = g?.paths[g.index],
    last = activeDraft?.points.at(-1);
  const box2 = (a: Point, b: Point) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y) });
  const gest = gesture.current;
  const marquee = gest?.kind === "marquee" && cursor.current ? box2(matrix.transformPoint(gest.start), matrix.transformPoint(cursor.current)) : null;
  const lasso = gest?.kind === "lasso" ? gest.points!.map((p) => matrix.transformPoint(p)) : null;
  const penHover = g && !gest && cursor.current && last;
  const close = penHover && activeDraft!.points.length > 1 && length(sub(activeDraft!.points[0], cursor.current!)) * z <= 8;
  const c = chain.current;
  const chainFrom = c && shown ? chainPoint(c, shown) : null;
  const picked = new Set(picks.vertices),
    pickedSegments = new Set(picks.segments);
  const r = 4 / z;
  return (
    <svg
      ref={svg}
      aria-label="Vector controls"
      data-edit-tool={editing ? mode : undefined}
      style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none", overflow: "hidden" }}
    >
      <g transform={matrix.toString()} fill="none" strokeWidth={1 / z}>
        {g && (
          <g stroke={blue}>
            <path d={serializePath(g.paths)} />
            {penHover && (
              <path d={serializePath([{ closed: false, points: [last!, close ? activeDraft!.points[0] : anchor(cursor.current!)] }])} />
            )}
            {!g.pencil &&
              activeDraft!.points.map((p, i) => (
                <g key={i}>
                  {(["in", "out"] as const).map(
                    (side) =>
                      p[side] && (
                        <g key={side}>
                          <line x1={p.x} y1={p.y} x2={p[side]!.x} y2={p[side]!.y} stroke={grey} />
                          <rect x={p[side]!.x - r * 0.75} y={p[side]!.y - r * 0.75} width={r * 1.5} height={r * 1.5} transform={`rotate(45 ${p[side]!.x} ${p[side]!.y})`} fill="white" />
                        </g>
                      ),
                  )}
                  <circle cx={p.x} cy={p.y} r={r} fill="white" strokeWidth={1.5 / z} />
                  {close && i === 0 && <circle cx={p.x} cy={p.y} r={8 / z} />}
                </g>
              ))}
          </g>
        )}
        {editing && shown && !g && (
          <>
            {drawn && <path d={drawn.d} stroke={blue} />}
            {hover.current && !gest && <path d={hover.current} fill={blue} fillOpacity={0.18} stroke={blue} strokeDasharray={`${4 / z} ${3 / z}`} />}
            {shown.segments.map((_, s) => (
              <path
                key={"seg" + s}
                className="ce-vector-segment"
                data-vseg={s}
                d={segmentPath(shown, s)}
                stroke={gest?.hits?.has(s) ? red : pickedSegments.has(s) ? blue : "transparent"}
                strokeWidth={(gest?.hits?.has(s) || pickedSegments.has(s) ? 2 : 10) / z}
                pointerEvents="stroke"
              />
            ))}
            {chainFrom && cursor.current && (
              <path
                d={serializePath([{ closed: false, points: [{ ...chainFrom, in: null, out: c!.out }, anchor(cursor.current)] }])}
                stroke={blue}
              />
            )}
            {c && typeof c.from !== "number" && <circle cx={c.from.x} cy={c.from.y} r={r} fill={blue} stroke="white" strokeWidth={1.5 / z} />}
            {shown.segments.map((sg, s) =>
              (["a", "b"] as const).map((end) => {
                const h = end === "a" ? sg.ta : sg.tb;
                const v = sg[end],
                  other = end === "a" ? sg.b : sg.a;
                if (!h || (!picked.has(v) && !picked.has(other) && !pickedSegments.has(s))) return null;
                const p = shown.vertices[v];
                const on = active.current?.s === s && active.current.end === end;
                return (
                  <g key={s + end}>
                    <line x1={p.x} y1={p.y} x2={h.x} y2={h.y} stroke={on ? blue : grey} />
                    <rect
                      data-vhandle={s + ":" + end}
                      className="ce-vector-handle"
                      x={h.x - r * 0.75}
                      y={h.y - r * 0.75}
                      width={r * 1.5}
                      height={r * 1.5}
                      transform={`rotate(45 ${h.x} ${h.y})`}
                      fill={on ? blue : "white"}
                      stroke={blue}
                      pointerEvents="all"
                      cursor="move"
                    />
                  </g>
                );
              }),
            )}
            {shown.vertices.map((p, i) => (
              <circle
                key={"v" + i}
                data-vpoint={i}
                className="ce-vector-anchor"
                cx={p.x}
                cy={p.y}
                r={r}
                fill={picked.has(i) ? blue : "white"}
                stroke={picked.has(i) ? "white" : blue}
                strokeWidth={1.5 / z}
                pointerEvents="all"
                cursor={mode === "move" || mode === "lasso" ? "move" : undefined}
              />
            ))}
          </>
        )}
      </g>
      {marquee && <rect {...marquee} stroke={blue} fill={blue} fillOpacity={0.12} />}
      {lasso && <polygon points={lasso.map((p) => p.x + "," + p.y).join(" ")} stroke={blue} fill={blue} fillOpacity={0.12} strokeDasharray="4 3" />}
      {gest?.kind === "erase" && (
        <polyline points={gest.points!.map((p) => matrix.transformPoint(p)).map((p) => p.x + "," + p.y).join(" ")} stroke={red} strokeWidth={2} fill="none" strokeLinecap="round" />
      )}
    </svg>
  );
}
