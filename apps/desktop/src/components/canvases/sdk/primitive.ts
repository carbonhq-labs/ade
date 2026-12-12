import {
  createChange,
  createMove,
  createResize,
  createSelection,
  createTreeReorder,
  createViewport,
  css,
  definePrimitive,
  live,
  matchesShortcut,
  type MoveDraft,
  type ResizeDraft,
  type ResizeHandle,
  type TreeReorderDraft,
  type Viewport,
} from "@ui-sdk/core";
import { degrees, type Document, type Layer, type LayerKind } from "@/components/canvases/document";
import { measureSelection, preservesFlow, selectionRoots, wrapLayers } from "@/components/canvases/layerSelection";
import { pageLayers } from "@/components/canvases/pageLayers";
import { isShapeTool, shapeGeometry, type ShapeTool } from "@/components/canvases/shapeTools";
import {
  alignedOffset,
  flowOf,
  padPatch,
  rotated,
  sizingOf,
  switchFlow,
  withSizing,
  type Axis,
  type Flow,
  type Place,
  type Sizing,
} from "@/components/canvases/layoutModel";
import {
  ancestorsOf,
  boxOf,
  byId,
  duplicate,
  inFlow,
  drawnLayer,
  fitPaths,
  remove,
  reparent,
  rowsOf,
  shownRows,
  subtree,
  topmost,
  update,
  withBoxes,
  withPositions,
  type Box,
  type Point,
  type Row,
  type ShownRow,
} from "./doc";
import { alignments, distances, shift, snapEdges, snapMove, union, type Line, type Rect } from "./guides";

/** What a press on the board makes: a box tool or a shape drags to size, Pen and Pencil draw paths. */
export type DrawTool = Extract<LayerKind, "Frame" | "Rectangle" | "Text"> | ShapeTool;
export type Tool = "select" | "hand" | "Ask" | "Pen" | "Pencil" | DrawTool;
const isDrawTool = (tool: Tool): tool is DrawTool => isShapeTool(tool) || tool === "Frame" || tool === "Rectangle" || tool === "Text";
/** A lasso drag, in board pixels, and the page-level layers it touches. */
type Lasso = { left: number; top: number; right: number; bottom: number; start: Point; base: string[]; keys: string[]; moved: boolean; pointer: number };
/** A drag making a new layer, in canvas units. */
type Drawing = { tool: DrawTool; start: Point; end: Point; pointer: number };

/**
 * The document is the owner's, never the editor's: an agent or another window can change the
 * file while it is open, so the editor asks for each edit and shows whatever comes back.
 * History lives with the owner for the same reason.
 */
export type CanvasEditorOptions = {
  document: Document;
  /**
   * Asks the owner to take an edit; `false` refuses it. `base` is the document the edit was made
   * from, so an owner whose document has moved on can refuse rather than lose the newer one.
   * Edits sharing a `group` are one undo step.
   */
  onDocumentChange?: (doc: Document, details: { base: Document; group?: string }) => boolean | void;
  onUndo?: () => void;
  onRedo?: () => void;
  /** Look, do not touch: an agent is drafting on this document. Panning, zooming and selecting stay. */
  locked?: boolean;
  canAsk?: boolean;
  /** The view a page last had, to open it there again; none opens it fresh. */
  view?: (page: string) => Viewport | undefined;
  /** The layers open in the layers panel when the editor starts; `"all"` opens every one. Defaults to none. */
  openLayers?: string[] | "all";
  /** Hears the open layers change, to keep them for the next time the file opens. */
  onOpenLayersChange?: (open: string[]) => void;
};

type State = {
  /** Moves with every document taken in; see `derive`. */
  rev: number;
  doc: Document;
  page: string;
  tool: Tool;
  selected: string[];
  hovered: string | null;
  editing: string | null;
  viewport: Viewport;
  positions: Record<string, Point>;
  rows: Row[];
  /** Layers whose children show in the layers panel. Not the document's: folding is the reader's view. */
  open: string[];
  moving: MoveDraft | null;
  resizing: ResizeDraft | null;
  lasso: Lasso | null;
  reordering: TreeReorderDraft | null;
  panning: boolean;
  /** Snap guides and the auto layout insertion line, written while a drag runs. */
  guides: Line[];
  /** ⌥ is held: distances from the selection to the hovered layer. */
  measuring: boolean;
  /**
   * Bumped once React has drawn a render, and when a layer's size changes. A commit's live
   * pass runs before React redraws the layers, so overlays measuring then would read the
   * layer where it was; this is their second look.
   */
  layout: number;
  /** An agent working on the board, drawn as a named cursor and a selection of its own. */
  agent: Agent | null;
  agentTarget: string | null;
  /** Layers an agent has placed but not finished: drawn as skeletons, and locked. */
  building: string[];
  drawing: Drawing | null;
  /** Why the last structural edit was refused, such as a wrap that would move auto layout children. */
  notice: string;
};

export type Agent = { name: string; color: string };

/** An overlay box in canvas units; `rotate` follows a single rotated layer. */
export type Frame = { left: number; top: number; width: number; height: number; rotate: number };

// Rounded, so an unchanged box writes the same string and the write is skipped, leaving layout clean.
const frameCss = (f: Frame) =>
  css({ left: round(f.left) + "px", top: round(f.top) + "px", width: round(f.width) + "px", height: round(f.height) + "px", rotate: f.rotate ? f.rotate + "deg" : undefined });

const round = (n: number) => Math.round(n * 100) / 100;

/** Blurs the text layer being edited, which is what saves it: clearing `editing` alone throws the typing away. */
function blurEditing(from: Element, editing: string) {
  const active = from.ownerDocument.activeElement;
  if (active instanceof HTMLElement && active.isContentEditable && active.closest("[data-layer]")?.getAttribute("data-layer") === editing) active.blur();
}

/** Caches one derivation per store state, since every overlay part reads it on each change. */
function perState<T>(read: (s: State) => T) {
  let last: State | undefined;
  let value!: T;
  return (s: State) => {
    if (s !== last) {
      last = s;
      value = read(s);
    }
    return value;
  };
}

/** Every layer with a child, which is every one a fold could close. */
const openAll = (doc: Document) => [...new Set(doc.elements.flatMap((l) => (l.parent ? [l.parent] : [])))];

/**
 * A part re-checks what it read on every store write and compares by value, and when a new document
 * equals the drawn one it keeps the old snapshot, so a reload or a save coming back cost a walk over
 * every layer per pan and zoom step from then on (CBN-352). Parts read `rev` before `doc`: checked in
 * that order, a new document fails on the number and re-renders once instead.
 */
let revs = 0;
const derive = (doc: Document, page: string) => ({
  rev: ++revs,
  doc,
  positions: Object.fromEntries(doc.elements.map((l) => [l.id, { x: l.x, y: l.y }])),
  rows: rowsOf(doc, page),
});

/** The key went to a field, editable text or a playing video's controls, so it is theirs, not the canvas's. */
export const typing = (event: Event) => {
  const t = event.target;
  return t instanceof HTMLElement && (
    t.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT", "VIDEO"].includes(t.tagName) ||
    !!t.closest('[role="combobox"], [role="listbox"]')
  );
};

/**
 * The React adapter hands slot handlers the native event, so stopPropagation there never
 * stops React's own bubbling: a press on a nested layer reaches every ancestor layer's
 * handler too. Each layer handler acts only for the innermost layer under the event.
 */

/** How far a drawing drag went, rounded as it will land; none while it is still a click. */
function dragged(d: Drawing, zoom: number) {
  const delta = { x: Math.round(d.end.x - d.start.x), y: Math.round(d.end.y - d.start.y) };
  return Math.hypot(delta.x, delta.y) * zoom > 4 ? delta : undefined;
}

/** The outline a drag draws, placed on the page. */
function draftShape(d: Drawing, zoom: number) {
  const delta = dragged(d, zoom);
  if (!delta) return;
  const { x: dx, y: dy } = delta;
  if (isShapeTool(d.tool)) {
    const g = shapeGeometry(d.tool, dx, dy);
    return { ...g, x: d.start.x + g.x, y: d.start.y + g.y, width: Math.max(1, g.width), height: Math.max(1, g.height) };
  }
  const width = Math.abs(dx),
    height = Math.abs(dy);
  return { x: d.start.x + Math.min(0, dx), y: d.start.y + Math.min(0, dy), width, height, d: `M0 0H${width}V${height}H0Z` };
}

/** Past this many layers a page is huge: fitting it all on screen would draw every one. */
export const hugePage = 2000;
export const isHugePage = (doc: Document, page: string) => {
  let count = 0;
  for (const l of doc.elements) if (l.page === page && ++count > hugePage) return true;
  return false;
};

// Keyed by the letter, with ⇧ in front for a shifted one.
const toolKeys: Record<string, Tool> = {
  c: "Ask", v: "select", h: "hand", f: "Frame", r: "Rectangle", t: "Text",
  p: "Pen", "⇧p": "Pencil", l: "Line", "⇧l": "Arrow", o: "Ellipse",
};

export const handles: Exclude<ResizeHandle, "move">[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** How many guide lines the board keeps mounted; lines past it are not drawn. */
export const guideSlots = 16;

/**
 * The canvas editor as one ui-sdk primitive: board, layers panel and selection share one
 * store, so a pick in either shows in both without wiring.
 */
export const canvasEditor = definePrimitive({
  name: "canvas-editor",
  options: { document: "value", onDocumentChange: "action", onUndo: "callback", onRedo: "callback", locked: "boolean", canAsk: "boolean", view: "callback",
    openLayers: "value", onOpenLayersChange: "callback" },
  state: (options: CanvasEditorOptions): State => ({
    ...derive(options.document, options.document.pages[0]?.id ?? ""),
    page: options.document.pages[0]?.id ?? "",
    open: options.openLayers === "all" ? openAll(options.document) : (options.openLayers ?? []),
    tool: "select",
    selected: [],
    hovered: null,
    editing: null,
    viewport: { x: 0, y: 0, zoom: 1 },
    moving: null,
    resizing: null,
    lasso: null,
    reordering: null,
    panning: false,
    guides: [],
    measuring: false,
    layout: 0,
    agent: null,
    agentTarget: null,
    building: [],
    notice: "",
    drawing: null,
  }),
  live: ["viewport", "moving", "resizing", "lasso", "hovered", "panning", "guides", "measuring", "layout", "agentTarget", "drawing"],
  api: (context) => {
    const change = createChange(context);
    const get = () => context.store.get();
    // Text layers size themselves; the board reports what it measured so handles fit them.
    const measured = new Map<string, { width: number; height: number }>();
    const observed = new WeakMap<Element, string>();
    const reportOnce = new WeakSet<Element>();
    const sizes = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const key = observed.get(entry.target),
          el = entry.target as HTMLElement;
        if (key) measured.set(key, { width: el.offsetWidth, height: el.offsetHeight });
        if (reportOnce.delete(el)) sizes.unobserve(el);
      }
      context.store.set({ layout: get().layout + 1 });
    });

    /**
     * Asks the owner for an edit and shows it at once, without waiting for the document to come
     * back as an option: the behaviors read the store straight after they commit.
     */
    function commit(doc: Document, extra: Partial<State> = {}, group?: string) {
      if (frozen()) return false;
      doc = fitPaths(doc, get().doc);
      if (context.options().onDocumentChange?.(doc, { base: get().doc, group }) === false) return false;
      // An edit that lands answers whatever the last refusal said.
      context.store.set({ ...derive(doc, get().page), notice: "", ...extra });
      return true;
    }
    // A document the editor did not ask for: an undo, an agent's edit, a reload. Whatever
    // pointed at a layer or page that is gone lets go of it.
    context.onOptions(({ document: doc, locked, canAsk }) => {
      const s = get();
      const tool = (locked && s.tool !== "hand") || (s.tool === "Ask" && !canAsk) ? "select" : s.tool;
      if (doc === s.doc && tool === s.tool && !(locked && s.editing)) return;
      const page = doc.pages.some((p) => p.id === s.page) ? s.page : (doc.pages[0]?.id ?? "");
      const index = byId(doc);
      const onPage = (id: string) => index.get(id)?.page === page;
      const kept = (keys: string[], has: (id: string) => boolean) => (keys.every(has) ? keys : keys.filter(has));
      context.store.set({
        ...derive(doc, page),
        page,
        selected: kept(s.selected, onPage),
        building: kept(s.building, (id) => index.has(id)),
        tool,
        editing: !locked && s.editing && onPage(s.editing) ? s.editing : null,
        hovered: s.hovered && onPage(s.hovered) ? s.hovered : null,
        agentTarget: s.agentTarget && index.has(s.agentTarget) ? s.agentTarget : null,
      });
    });
    const layers = () => byId(get().doc);
    const label = (key: string) => layers().get(key)?.name;
    /** A layer an agent is still building takes no edits from the reader. */
    const locked = (key: string) => get().building.includes(key);
    /** No edit lands while the owner has the document locked; `commit` is where every one of them passes. */
    const frozen = () => !!context.options().locked;
    const fixed = (key: string) => frozen() || locked(key);
    const boxes = (state: State) => {
      const out: Record<string, Box> = {};
      for (const l of state.doc.elements) if (l.page === state.page) out[l.id] = boxOf(l, measured.get(l.id));
      return out;
    };

    // Layers are plain elements, registered by their ref: as SDK parts each one cost a check
    // and a binding on every change to the editor, which a page of thousands paid per pan step.
    const nodes = new Map<string, HTMLElement>();
    const nameBoxes = new Map<string, { at: unknown[]; frame: Frame | undefined }>();
    const element = (key: string) => nodes.get(key);
    /** A layer's bounding box on the page, read off the board, so auto layout and drafts in flight count. */
    // The world's zoom as it stands on screen, parsed once per transform rather than per layer.
    let transform = "",
      parsed = NaN;
    const appliedZoom = (t: string) => {
      if (t !== transform) [transform, parsed] = [t, t ? new DOMMatrix(t).a : NaN];
      return parsed;
    };
    const rect = (key: string): Rect | undefined => {
      const el = element(key);
      if (!el) return;
      // Measured against the world as it is on screen, not through the viewport: on a pan or zoom an
      // overlay can re-read before the world takes its new transform, and `rectOf` would mix the old
      // transform with the new viewport, leaving the selection a step behind the layer.
      const world = context.element("world") as HTMLElement | null | undefined;
      const zoom = world ? appliedZoom(world.style.transform) : NaN;
      if (!world || !(zoom > 0)) return viewport.rectOf(el);
      const w = world.getBoundingClientRect(),
        r = el.getBoundingClientRect();
      return { left: (r.left - w.left) / zoom, top: (r.top - w.top) / zoom, right: (r.right - w.left) / zoom, bottom: (r.bottom - w.top) / zoom };
    };
    /** A layer's own box: its unrotated size about the rendered centre, which CSS rotation keeps. */
    const frameOf = (key: string): Frame | undefined => {
      const el = element(key),
        r = rect(key);
      if (!el || !r) return;
      const cx = (r.left + r.right) / 2,
        cy = (r.top + r.bottom) / 2;
      const rotate = degrees(layers().get(key)?.style.rotate);
      return { left: cx - el.offsetWidth / 2, top: cy - el.offsetHeight / 2, width: el.offsetWidth, height: el.offsetHeight, rotate };
    };
    /** Where the board put a layer inside its parent, and its size. */
    const local = (key: string) => {
      const el = element(key);
      return el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : undefined;
    };
    const onPage = () => get().doc.elements.filter((l) => l.page === get().page);
    const threshold = () => 6 / get().viewport.zoom;

    // Where a drag of an auto layout child would land among its siblings.
    type Landing = { key: string; parent: string; index: number; line: Line };
    let landing: Landing | null = null;
    function landingFor(key: string, dx: number, dy: number): Landing | undefined {
      const doc = get().doc;
      const layer = byId(doc).get(key);
      const self = rect(key);
      if (!layer?.parent || !inFlow(doc, layer) || !self) return;
      const flow = flowOf(byId(doc).get(layer.parent)!.style);
      const others = doc.elements
        .filter((l) => l.parent === layer.parent && l.id !== key)
        .flatMap((l) => {
          const r = rect(l.id);
          return r ? [r] : [];
        });
      const at = shift(self, dx, dy);
      const cx = (at.left + at.right) / 2,
        cy = (at.top + at.bottom) / 2;
      const across = flow !== "vertical";
      const after = (r: Rect) =>
        flow === "grid"
          ? cy > r.bottom || (cy >= r.top && cx > (r.left + r.right) / 2)
          : across
            ? cx > (r.left + r.right) / 2
            : cy > (r.top + r.bottom) / 2;
      const index = others.filter(after).length;
      const prev = others[index - 1],
        next = others[index];
      const near = next ?? prev ?? self;
      let line: Line;
      if (across) {
        const x = prev && next ? (prev.right + next.left) / 2 : next ? next.left - 2 : (prev ?? self).right + 2;
        line = { kind: "insert", x1: x, y1: near.top, x2: x, y2: near.bottom };
      } else {
        const span = union(others) ?? self;
        const y = prev && next ? (prev.bottom + next.top) / 2 : next ? next.top - 2 : (prev ?? self).bottom + 2;
        line = { kind: "insert", x1: span.left, y1: y, x2: span.right, y2: y };
      }
      return { key, parent: layer.parent, index, line };
    }

    // Figma-style snapping without forking the SDK: createMove and createResize write their
    // drafts through this store, and both commit from the draft, so a snapped draft is what lands.
    let snap: { targets: Rect[]; moving?: Rect; origin?: Point; flow?: boolean } | null = null;
    const targetsBesides = (keys: string[]) => {
      const family = subtree(get().doc, keys);
      return onPage().flatMap((l) => {
        const r = family.has(l.id) ? undefined : rect(l.id);
        return r ? [r] : [];
      });
    };
    function snapped(patch: Partial<State>): Partial<State> {
      if ("moving" in patch) {
        const d = patch.moving;
        if (!d) {
          snap = null;
          return { ...patch, guides: [] };
        }
        if (!snap) {
          const flow = d.keys.length === 1 && !!landingFor(d.keys[0], 0, 0);
          snap = flow
            ? { targets: [], flow }
            : { targets: targetsBesides(d.keys), moving: union(d.keys.flatMap((k) => rect(k) ?? [])) };
          landing = null;
        }
        if (snap.flow) {
          landing = landingFor(d.keys[0], d.dx, d.dy) ?? null;
          return { ...patch, guides: landing ? [landing.line] : [] };
        }
        if (!snap.moving) return patch;
        const r = snapMove(snap.moving, snap.targets, d.dx, d.dy, threshold());
        return { ...patch, moving: { ...d, dx: r.dx, dy: r.dy }, guides: r.guides };
      }
      if ("resizing" in patch) {
        const d = patch.resizing;
        if (!d) {
          snap = null;
          return { ...patch, guides: [] };
        }
        if (!snap) {
          const f = frameOf(d.key),
            l = layers().get(d.key);
          snap = { targets: targetsBesides([d.key]), origin: f && l ? { x: f.left - l.x, y: f.top - l.y } : { x: 0, y: 0 } };
        }
        const o = snap.origin!;
        const at: Rect = { left: d.box.x + o.x, top: d.box.y + o.y, right: d.box.x + d.box.width + o.x, bottom: d.box.y + d.box.height + o.y };
        const e = snapEdges(at, d.handle, snap.targets, threshold());
        const box = { x: d.box.x + e.left, y: d.box.y + e.top, width: d.box.width - e.left + e.right, height: d.box.height - e.top + e.bottom };
        const moved: Rect = { left: at.left + e.left, top: at.top + e.top, right: at.right + e.right, bottom: at.bottom + e.bottom };
        return { ...patch, resizing: { ...d, box }, guides: alignments(moved, snap.targets) };
      }
      return patch;
    }
    const snapping = {
      store: { ...context.store, set: (patch: Partial<State>) => context.store.set(snapped(patch)) } as typeof context.store,
      onDestroy: context.onDestroy,
    };

    const viewport = createViewport(context, {
      key: "viewport",
      surface: () => context.element("board"),
      minZoom: () => 0.05,
      maxZoom: () => 16,
    });
    const selection = createSelection(context, {
      key: "selected",
      set: (value, details) => change("selected", value, details),
      order: () => get().rows.map((r) => r.key),
      multiple: () => true,
    });
    /** A layer's box on the page: as drawn when it is, else from the document, for culled ones. */
    const pageBox = (l: Layer) => {
      const r = rect(l.id);
      if (r) return r;
      const b = boxOf(l, measured.get(l.id));
      return { left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height };
    };
    /**
     * Follows a lasso drag. Like the real board, it picks what sits on the page, never inside a
     * frame, and a shift drag adds to the selection.
     */
    function lassoTo(event: PointerEvent, done: boolean) {
      const d = get().lasso;
      const board = context.element("board") as HTMLElement | null | undefined;
      if (!d || d.pointer !== event.pointerId || !board) return false;
      const r = board.getBoundingClientRect();
      const x = event.clientX - r.left,
        y = event.clientY - r.top;
      const area = { left: Math.min(d.start.x, x), top: Math.min(d.start.y, y), right: Math.max(d.start.x, x), bottom: Math.max(d.start.y, y) };
      const moved = d.moved || Math.hypot(x - d.start.x, y - d.start.y) > 3;
      const a = viewport.toCanvas(r.left + area.left, r.top + area.top),
        b = viewport.toCanvas(r.left + area.right, r.top + area.bottom);
      const keys = moved
        ? onPage()
            .filter((l) => {
              if (l.parent || locked(l.id)) return false;
              const box = pageBox(l);
              return box.left <= b.x && box.top <= b.y && box.right >= a.x && box.bottom >= a.y;
            })
            .map((l) => l.id)
        : [];
      if (!done) context.store.set({ lasso: { ...d, ...area, keys, moved } });
      else {
        context.store.set({ lasso: null });
        if (moved) change("selected", [...new Set([...d.base, ...keys])], { reason: "lasso", event });
      }
      return true;
    }
    const move = createMove(snapping, {
      key: "positions",
      draft: "moving",
      // An auto layout child has no position of its own: a drag drops it where the insertion
      // line was, and an arrow key steps it one place along the flow.
      set: (value) => {
        let doc = get().doc;
        const all = byId(doc);
        const free: typeof value = {};
        for (const [key, at] of Object.entries(value)) {
          const l = all.get(key);
          if (!l || (at.x === l.x && at.y === l.y)) continue;
          if (!inFlow(doc, l)) free[key] = at;
          else if (landing?.key === key) doc = reparent(doc, key, landing.parent, landing.index);
          else {
            const siblings = doc.elements.filter((x) => x.parent === l.parent);
            const step = Math.sign(at.x - l.x + at.y - l.y);
            const index = Math.max(0, Math.min(siblings.length - 1, siblings.indexOf(l) + step));
            doc = reparent(doc, key, l.parent, index);
          }
        }
        landing = null;
        return commit(withPositions(doc, free));
      },
      group: (key) => (get().selected.includes(key) ? topmost(get().doc, get().selected) : [key]),
      scale: () => get().viewport.zoom,
      disabled: fixed,
      label,
    });
    const resize = createResize(snapping, {
      boxes,
      draft: "resizing",
      // The SDK hands back every box; writing them all would pin content-sized text to pixels.
      set: (value) => {
        const now = boxes(get());
        const same = (a: Box, b?: Box) => !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
        return commit(withBoxes(get().doc, Object.fromEntries(Object.entries(value).filter(([k, b]) => !same(b, now[k])))));
      },
      scale: () => get().viewport.zoom,
      disabled: fixed,
      label,
    });
    const tree = createTreeReorder(context, {
      key: "rows",
      draft: "reordering",
      // A layer dropped into a closed frame opens it, so the reader sees where it went.
      set: (_rows, { key, parent, index }) => commit(reparent(get().doc, key, parent, index)) && (reveal([key]), true),
      indent: () => 14,
      preview: true,
      disabled: fixed,
      label,
    });

    /**
     * The layers panel's rows with what closed layers hide left out. Cached on its inputs, not per
     * state: a fresh array on every store change redrew the whole list, which a huge page pays for.
     */
    let last: { rows: Row[]; open: string[]; moving?: string[]; value: ShownRow[] } | undefined;
    const shown = (s: State): ShownRow[] => {
      const rows = tree.rows(s),
        moving = s.reordering?.keys;
      if (last?.rows !== rows || last.open !== s.open || last.moving !== moving)
        last = { rows, open: s.open, moving, value: shownRows(rows, new Set(s.open), moving) };
      return last.value;
    };
    const setOpen = (keys: string[]) => {
      // A deleted layer's fold goes with it, or the saved list only ever grows. Not during an
      // agent's preview: the board shows its draft then, and a layer missing there still exists.
      const open = frozen() ? keys : keys.filter((k) => byId(get().doc).has(k));
      context.store.set({ open });
      context.options().onOpenLayersChange?.(open);
    };
    /** Opens every layer above these, so their rows show. */
    function reveal(keys: string[]) {
      const open = new Set(get().open);
      const before = open.size;
      for (const key of keys) for (const a of ancestorsOf(get().doc, key)) open.add(a);
      if (open.size !== before) setOpen([...open]);
    }
    /** Opens or closes a layer; `deep` does the same to every layer inside it. */
    function fold(key: string, to: boolean, deep = false) {
      const parents = new Set(openAll(get().doc));
      const keys = deep ? [...subtree(get().doc, [key])].filter((k) => parents.has(k)) : [key];
      const open = new Set(get().open);
      for (const k of keys) {
        if (to) open.add(k);
        else open.delete(k);
      }
      setOpen([...open]);
    }
    /** ← and → on a row, as in a file tree: → opens or steps in, ← closes or steps out. */
    function foldKey(event: KeyboardEvent, key: string) {
      if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return false;
      const rows = shown(get());
      const at = rows.findIndex((r) => r.key === key);
      const row = rows[at];
      if (!row) return false;
      const right = event.key === "ArrowRight";
      if (row.parent && row.open !== right) fold(key, right);
      else {
        const next = right ? (row.open ? rows[at + 1]?.key : undefined) : layers().get(key)?.parent;
        if (next) {
          selection.choose(next, { reason: "item-press", event });
          // The row may be past the drawn range until the list follows the selection.
          requestAnimationFrame(() => context.element("tree")?.querySelector<HTMLElement>(`[data-row="${CSS.escape(next)}"]`)?.focus());
        }
      }
      return true;
    }

    function press(event: PointerEvent | MouseEvent, key: string) {
      if (locked(key)) return;
      const details = { reason: "item-press" as const, event };
      if (event.shiftKey) selection.toggle(key, details);
      else if (event.metaKey || event.ctrlKey) selection.extend(key, { ...details, from: get().selected.at(-1) ?? null });
      else if (!get().selected.includes(key)) selection.choose(key, details);
    }

    /** Ends a drag made with a drawing tool: a drag sizes the layer, a click places the default size. */
    function finishDrawing(d: Drawing) {
      const layer = drawnLayer(get().doc, get().page, d.tool, d.start, dragged(d, get().viewport.zoom));
      if (!commit({ ...get().doc, elements: [...get().doc.elements, layer] }, { selected: [layer.id], tool: "select", drawing: null })) {
        context.store.set({ drawing: null });
        return;
      }
      if (d.tool === "Text") context.store.set({ editing: layer.id });
    }

    function nudge(dx: number, dy: number) {
      const keys = topmost(get().doc, get().selected);
      if (keys.length) move.moveBy(keys, dx, dy, { reason: "move-key" });
    }

    /** The page's top-level layers' bounds, walked rather than spread: Math.min(...) overflows on a big page. */
    function pageBounds() {
      const page = get().page;
      let left = Infinity,
        top = Infinity,
        right = -Infinity,
        bottom = -Infinity;
      for (const l of get().doc.elements) {
        if (l.page !== page || l.parent) continue;
        const b = boxOf(l, measured.get(l.id));
        left = Math.min(left, b.x);
        top = Math.min(top, b.y);
        right = Math.max(right, b.x + b.width);
        bottom = Math.max(bottom, b.y + b.height);
      }
      return left === Infinity ? undefined : { left, top, right, bottom };
    }

    function fit() {
      const bounds = pageBounds();
      if (!bounds) return viewport.setViewport({ x: 0, y: 0, zoom: 1 });
      viewport.fit(bounds, { padding: 64, maxZoom: 1 });
    }

    /**
     * Opens the page: at the view it last had, else fitted, unless it is huge. Fitted, a huge page
     * puts every layer on screen and the board draws them all, so it opens at 100% on its top-left.
     */
    function open() {
      const page = get().page;
      const saved = context.options().view?.(page);
      if (saved) return viewport.setViewport(saved);
      if (!isHugePage(get().doc, page)) return fit();
      const bounds = pageBounds();
      viewport.setViewport({ x: 48 - (bounds?.left ?? 0), y: 48 - (bounds?.top ?? 0), zoom: 1 });
    }

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === " ") context.store.set({ panning: false });
      if (event.key === "Alt") context.store.set({ measuring: false });
    };
    // ⌥ measures wherever focus is, as in Figma, so it is read off the window.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Alt") context.store.set({ measuring: true });
    };
    const onBlur = () => context.store.set({ measuring: false, panning: false });
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
    // A drag or a lasso touches a few layers. One subscriber writes their styles, rather than a
    // live binding on every layer, which ran on every pan step for every layer on the page.
    const drafted = new Map<string, string[]>();
    let lassoed: string[] = [];
    let marked = { selected: [] as string[], building: [] as string[] };
    let ringed = new Set<string>(),
      ringedAt = 0;
    const unsubscribeDrafts = context.store.subscribe((_, __, changed) => {
      const s = get();
      for (const attr of ["selected", "building"] as const) {
        if (!changed.includes(attr)) continue;
        const now = s[attr];
        for (const key of marked[attr]) if (!now.includes(key)) element(key)?.removeAttribute("data-" + attr);
        for (const key of now) element(key)?.setAttribute("data-" + attr, "");
        marked = { ...marked, [attr]: now };
      }
      // A ring round a lassoed or building layer keeps one screen pixel, so those few layers take
      // the zoom themselves: on the world above them it restyled every layer per zoom step.
      // A pan leaves the zoom alone, so it rewrites nothing.
      if (changed.includes("building") || changed.includes("lasso") || (changed.includes("viewport") && s.viewport.zoom !== ringedAt)) {
        ringedAt = s.viewport.zoom;
        const now = new Set([...s.building, ...(s.lasso?.keys ?? [])]);
        for (const key of ringed) if (!now.has(key)) element(key)?.style.removeProperty("--px");
        for (const key of now) element(key)?.style.setProperty("--px", 1 / s.viewport.zoom + "px");
        ringed = now;
      }
      if (!changed.some((k) => k === "moving" || k === "resizing" || k === "lasso")) return;
      const next = new Map<string, string>();
      for (const key of s.moving?.keys ?? []) next.set(key, move.style(s, key) ?? "");
      if (s.resizing) next.set(s.resizing.key, [next.get(s.resizing.key), resize.style(s, s.resizing.key)].filter(Boolean).join(";"));
      for (const [key, props] of drafted) {
        if (next.has(key)) continue;
        const el = element(key);
        for (const prop of props) el?.style.removeProperty(prop);
        drafted.delete(key);
      }
      for (const [key, css] of next) {
        const el = element(key);
        if (!el) continue;
        const props: string[] = [];
        for (const pair of css.split(";")) {
          const at = pair.indexOf(":");
          if (at < 0) continue;
          const prop = pair.slice(0, at).trim();
          el.style.setProperty(prop, pair.slice(at + 1).trim());
          props.push(prop);
        }
        for (const prop of drafted.get(key) ?? []) if (!props.includes(prop)) el.style.removeProperty(prop);
        drafted.set(key, props);
      }
      const touched = s.lasso?.keys ?? [];
      for (const key of lassoed) if (!touched.includes(key)) element(key)?.removeAttribute("data-lassoed");
      for (const key of touched) element(key)?.setAttribute("data-lassoed", "");
      lassoed = touched;
    });
    // A layer selected anywhere, on the board or by an agent, opens its parents so its row shows.
    const unsubscribeFolds = context.store.subscribe((_, __, changed) => {
      if (changed.includes("selected")) reveal(get().selected);
    });
    context.onDestroy(() => {
      unsubscribeDrafts();
      unsubscribeFolds();
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
      sizes.disconnect();
    });

    return {
      viewport,
      camera: {
        get: viewport.get,
        subscribe: (notify: () => void) => context.store.subscribe((_, __, changed) => {
          if (changed.includes("viewport")) notify();
        }),
      },
      selection,
      move,
      resize,
      tree,
      shown,
      fold,
      foldKey,
      /** Closes every layer in the panel. */
      collapseAll: () => setOpen([]),
      press,
      /** Starts a drag with a drawing tool; the board follows it until the pointer lets go. */
      startDrawing(event: PointerEvent, el: Element) {
        const { tool } = get();
        if (frozen() || !isDrawTool(tool)) return;
        const at = viewport.toCanvas(event.clientX, event.clientY);
        el.setPointerCapture?.(event.pointerId);
        context.store.set({ drawing: { tool, start: at, end: at, pointer: event.pointerId } });
      },
      followDrawing(event: PointerEvent, done: boolean) {
        const d = get().drawing;
        if (!d || d.pointer !== event.pointerId) return;
        const next = { ...d, end: viewport.toCanvas(event.clientX, event.clientY) };
        if (done) finishDrawing(next);
        else context.store.set({ drawing: next });
      },
      cancelDraw: () => context.store.set({ drawing: null }),
      fit,
      open,
      frameOf,
      /**
       * A frame's box for its name. Boxes are in canvas units, so only these fields move one; a pan,
       * zoom or hover reuses the last, and a page of frames measures nothing per pan step.
       */
      nameBox(s: State, key: string) {
        // `rev` rather than `doc`, so an entry holds no document alive.
        const at = [s.rev, s.page, s.layout, s.moving, s.resizing, s.reordering];
        const last = nameBoxes.get(key);
        if (last && last.at.every((v, i) => v === at[i])) return last.frame;
        const frame = frameOf(key);
        nameBoxes.set(key, { at, frame });
        return frame;
      },
      /** Drops a name's box once it leaves the board, culled or deleted. */
      forgetName: (key: string) => void nameBoxes.delete(key),
      /** A drawn layer's element, for presses that start outside it, as on a frame's name. */
      element,
      /**
       * Registers a drawn layer: its element for every measurement, and its rendered size, for layers
       * whose CSS hugs or fills (`sizesItself`). One observer serves every layer, and a batch of new sizes asks the
       * overlays to measure again once: per layer, opening a page re-ran every layer's bindings n² times.
       */
      attach(el: HTMLElement, key: string, sizesItself = true) {
        nodes.set(key, el);
        observed.set(el, key);
        // A layer with a size in pixels is observed for its first report alone. WebKit checks every
        // observed element on every frame, which was a quarter of each pan step on a page of
        // thousands (#400). That first report is still needed: it is what tells the overlays a
        // layer has arrived, after layout, and without it a selected layer mounting out of view
        // kept its selection box hidden.
        sizes.observe(el);
        if (!sizesItself) reportOnce.add(el);
        const s = get();
        el.toggleAttribute("data-selected", s.selected.includes(key));
        el.toggleAttribute("data-building", s.building.includes(key));
        if (ringed.has(key)) el.style.setProperty("--px", 1 / s.viewport.zoom + "px");
        return () => {
          sizes.unobserve(el);
          observed.delete(el);
          if (nodes.get(key) === el) nodes.delete(key);
        };
      },
      /** Starts a lasso on empty board. */
      lassoFrom(event: PointerEvent, board: Element) {
        const r = board.getBoundingClientRect();
        const at = { x: event.clientX - r.left, y: event.clientY - r.top };
        board.setPointerCapture?.(event.pointerId);
        context.store.set({
          lasso: { left: at.x, top: at.y, right: at.x, bottom: at.y, start: at, base: event.shiftKey ? get().selected : [], keys: [], moved: false, pointer: event.pointerId },
        });
      },
      followLasso: (event: PointerEvent, done: boolean) => lassoTo(event, done),
      cancelLasso: () => context.store.set({ lasso: null }),
      /** Has the overlays measure the board again; see `State.layout`. */
      relayout: () => context.store.set({ layout: get().layout + 1 }),
      /** The rendered box of a layer inside its parent, for fields whose CSS says hug or fill. */
      size: (key: string) => local(key),
      /** The selection's box: the layer's own for one, the bounding box of all for several. */
      selectionFrame: perState((s: State): Frame | undefined => {
        if (s.selected.length === 1) return frameOf(s.selected[0]);
        const u = union(s.selected.flatMap((k) => rect(k) ?? []));
        return u && { left: u.left, top: u.top, width: u.right - u.left, height: u.bottom - u.top, rotate: 0 };
      }),
      /** The size badge, like Figma's "97 Hug × 26 Hug". */
      sizeLabel(s: State, f: Frame) {
        const one = s.selected.length === 1 ? layers().get(s.selected[0]) : undefined;
        const parent = one?.parent ? layers().get(one.parent) : undefined;
        const mode = (axis: Axis) => {
          if (!one) return "";
          const m = sizingOf(one, axis, parent ? flowOf(parent.style) : undefined);
          return m === "fixed" ? "" : m === "hug" ? " Hug" : " Fill";
        };
        return `${round(f.width)}${mode("width")} × ${round(f.height)}${mode("height")}`;
      },
      /** Guides from the drag in flight, else ⌥'s distances to the hovered layer. */
      lines: perState((s: State): Line[] => {
        if (s.guides.length) return s.guides;
        if (!s.measuring || s.moving || s.resizing || !s.hovered || !s.selected.length || s.selected.includes(s.hovered)) return [];
        const sel = union(s.selected.flatMap((k) => rect(k) ?? [])),
          hov = rect(s.hovered);
        return sel && hov ? distances(sel, hov) : [];
      }),
      /** Figma's alignment buttons: inside the parent for one layer, to each other for several. */
      align(axis: "x" | "y", where: Place) {
        const doc = get().doc,
          all = byId(doc);
        const keys = topmost(doc, get().selected).filter((k) => !inFlow(doc, all.get(k)!));
        if (keys.length === 1) {
          const l = all.get(keys[0])!,
            own = local(keys[0]),
            parent = l.parent ? element(l.parent) : null;
          if (!own || !parent) return;
          const inner = axis === "x" ? parent.clientWidth : parent.clientHeight;
          const [size, cross] = axis === "x" ? [own.w, own.h] : [own.h, own.w];
          const at = alignedOffset(where, inner, size, cross, degrees(l.style.rotate));
          if (at !== l[axis]) commit(update(doc, l.id, (x) => ({ ...x, [axis]: at })));
          return;
        }
        const rects = keys.flatMap((k) => {
          const r = rect(k);
          return r ? [{ k, r }] : [];
        });
        const u = union(rects.map((x) => x.r));
        if (!u || rects.length < 2) return;
        let next = doc;
        for (const { k, r } of rects) {
          const [lo, hi, a, b] = axis === "x" ? [r.left, r.right, u.left, u.right] : [r.top, r.bottom, u.top, u.bottom];
          const d = where === "start" ? a - lo : where === "end" ? b - hi : (a + b) / 2 - (lo + hi) / 2;
          if (Math.abs(d) >= 0.01) next = update(next, k, (x) => ({ ...x, [axis]: Math.round(x[axis] + d) }));
        }
        if (next !== doc) commit(next);
      },
      setFlow(id: string, flow: Flow) {
        commit(switchFlow(get().doc, id, flow, local));
      },
      setSizing(id: string, axis: Axis, mode: Sizing) {
        const size = local(id);
        commit(update(get().doc, id, (l) => withSizing(l, axis, mode, size && (axis === "width" ? size.w : size.h))));
      },
      setPad(id: string, x: Place, y: Place) {
        commit(update(get().doc, id, (l) => ({ ...l, style: { ...l.style, ...padPatch(l.style, flowOf(l.style), x, y) } })));
      },
      setStyle(id: string, patch: Record<string, string>, group?: string) {
        commit(update(get().doc, id, (l) => ({ ...l, style: { ...l.style, ...patch } })), {}, group);
      },
      rotate(id: string, by: number) {
        commit(update(get().doc, id, (l) => ({ ...l, style: { ...l.style, rotate: rotated(l.style.rotate, by) } })));
      },
      /**
       * How an agent's presence is drawn. The layers themselves arrive in the document, from its
       * preview; this only says who is working, which layers have just arrived and still show as
       * skeletons, and where its cursor and selection sit.
       */
      agent: {
        start: (agent: Agent) => context.store.set({ agent, agentTarget: null, building: [] }),
        /** The owner can learn who the agent is after it has started. */
        identify: (agent: Agent) => context.store.set({ agent }),
        arrive: (ids: string[]) => context.store.set({ building: [...new Set([...get().building, ...ids])] }),
        done(ids: string[]) {
          if (!ids.length) return;
          const ready = new Set(ids);
          context.store.set({ building: get().building.filter((k) => !ready.has(k)) });
        },
        target: (id: string | null) => context.store.set({ agentTarget: id }),
        stop: () => context.store.set({ agent: null, agentTarget: null, building: [] }),
      },
      /** The layers still showing as skeletons. */
      building: () => get().building,
      /** What `carbon canvas view state` reports of the editor. */
      view: () => {
        const { doc, page, selected, tool, viewport: at } = get();
        return { doc, page, selected, tool, viewport: at };
      },
      /** Selects layers from outside a press: an agent's `view select`, or a host's own list. */
      select: (ids: string[]) => context.store.set({ selected: ids, editing: null }),
      setTool(tool: Tool) {
        if (tool === "Ask" && !context.options().canAsk) return;
        if (!frozen() || tool === "select" || tool === "hand") context.store.set({ tool });
      },
      setPage(page: string) {
        context.store.set({ ...derive(get().doc, page), page, selected: [], editing: null, hovered: null });
        // The new page's layers mount on the next render; open it once they have.
        requestAnimationFrame(open);
      },
      setHovered: (hovered: string | null) => context.store.set({ hovered }),
      edit: (editing: string | null) => context.store.set({ editing: frozen() ? null : editing }),
      /** Inspector writes. Typing into one field joins one undo step. */
      write(apply: (doc: Document) => Document, group?: string) {
        const doc = get().doc,
          next = apply(doc);
        if (next !== doc) commit(next, {}, group);
      },
      // Undo is an edit too: while the document is locked it would rewrite what the agent drafts on.
      undo: () => void (frozen() || context.options().onUndo?.()),
      redo: () => void (frozen() || context.options().onRedo?.()),
      remove() {
        if (get().selected.length) commit(remove(get().doc, get().selected), { selected: [] });
      },
      /**
       * Wraps the selection in a new group or frame, measured off the board so layers that hug or
       * sit in auto layout keep the size they show. A wrap that would move auto layout children is
       * refused, with the reason left in `notice`.
       */
      wrap(kind: "Group" | "Frame") {
        const { doc, page, selected } = get();
        const board = context.element("board") as HTMLElement | null | undefined;
        if (selected.length < 2 || !board || frozen() || selected.some(locked)) return;
        const all = layers();
        const tree = pageLayers(doc.elements, page);
        try {
          const roots = selectionRoots(selected.map((id) => all.get(id)!).filter(Boolean), tree);
          const boxes = measureSelection(doc, roots, tree, board);
          const wrapped = wrapLayers(doc, roots, boxes, kind);
          if (!preservesFlow(wrapped.doc, roots, tree, board, boxes))
            return void context.store.set({ notice: "Wrapping would move layers in this auto layout. Select adjacent layers or switch the parent to Free." });
          commit(wrapped.doc, { selected: wrapped.ids, notice: "" });
        } catch (error) {
          context.store.set({ notice: error instanceof Error ? error.message : String(error) });
        }
      },
      duplicate() {
        if (!get().selected.length) return;
        const { doc, copies } = duplicate(get().doc, get().selected);
        commit(doc, { selected: copies });
      },
      keydown(event: KeyboardEvent) {
        // A handle, a tree row or a layer already took the key; see `innermost`.
        if (get().tool === "Ask" || typing(event) || event.defaultPrevented || (event.target as Element | null)?.closest(".ce-markup, carbon-annotate")) return;
        const { selected } = get();
        // Keys that change layers answer only from the board and the layers tree: the root also
        // holds the inspector and whatever the host floats over the stage, and Delete pressed on
        // a button there must not take the selection with it.
        const target = event.target as Node | null;
        const onLayers = !!target && [context.element("board"), context.element("tree")].some((el) => el?.contains(target));
        const letter = event.key.toLowerCase();
        // A shifted letter with no tool of its own still picks the plain one, as it did before ⇧P and ⇧L.
        const toolKey = !event.metaKey && !event.ctrlKey && !event.altKey ? (event.shiftKey && toolKeys["⇧" + letter]) || toolKeys[letter] : undefined;
        if (matchesShortcut(event, "mod+shift+z")) this.redo();
        else if (matchesShortcut(event, "mod+z")) this.undo();
        else if (event.key === "Escape" && get().drawing) this.cancelDraw();
        else if (event.key === "Escape" && selected.length) change("selected", [], { reason: "escape-key", event });
        else if (toolKey) this.setTool(toolKey);
        else if (!onLayers) return;
        else if (matchesShortcut(event, "mod+d")) this.duplicate();
        // By code: ⌥ turns G into another character on a Mac.
        // Only with something to wrap: otherwise ⌘G stays the app's, which opens a notification.
        else if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.code === "KeyG" && selected.length > 1) this.wrap(event.altKey ? "Frame" : "Group");
        else if (matchesShortcut(event, "mod+a")) selection.toggleAll({ reason: "list-navigation", event });
        else if (event.key === "Backspace" || event.key === "Delete") this.remove();
        else if (event.key === " " && !event.repeat) context.store.set({ panning: true });
        else if (event.key === "Enter" && selected.length === 1 && layers().get(selected[0])?.kind === "Text") this.edit(selected[0]);
        else if (event.key.startsWith("Arrow") && !event.altKey && selected.length) {
          const step = event.shiftKey ? 10 : 1;
          const [dx, dy] = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key]!;
          nudge(dx, dy);
        } else return;
        event.preventDefault();
        // The app binds some of the same chords on the document — ⌘G opens a notification, ⌘D
        // dictates — and those listeners ignore defaultPrevented, so a key used here ends here.
        event.stopPropagation();
      },
    };
  },
  slots: (slot) => ({
    root: slot({
      // `rev` first: the root's consumer spreads this, so it is read, and checked, before `doc`.
      state: (s: State) => ({ rev: s.rev, doc: s.doc, page: s.page, tool: s.tool, selected: s.selected, editing: s.editing, notice: s.notice }),
      attrs: () => ({}),
      on: { keydown: (event, { api }) => api.keydown(event as KeyboardEvent) },
    }),
    board: slot({
      role: "region",
      attrs: (s: State) => ({
        tabindex: "0",
        "aria-label": "Canvas",
        "data-tool": s.tool,
        style: css({ position: "relative", overflow: "clip", "touch-action": "none", "user-select": "none" }),
      }),
      live: live((s: State) => ({
        "data-panning": s.panning ? "" : undefined,
        "data-measuring": s.measuring ? "" : undefined,
        // Point editing draws its own handles, so the selection box and hover step aside.
        "data-vector-editing": s.editing && byId(s.doc).get(s.editing)?.path ? "" : undefined,
      })),
      // Fit once the board has a size; on mount it may have none yet.
      bind: (el, part) => {
        const observer = new ResizeObserver(() => {
          if (!el.clientWidth || !el.clientHeight) return;
          observer.disconnect();
          part.api.open();
        });
        observer.observe(el);
        return () => observer.disconnect();
      },
      on: {
        wheel: (event, { api }) => {
          if (!(event.target as Element)?.closest(".ce-comment-box")) api.viewport.wheel(event as WheelEvent);
        },
        keydown: (event, { api }) => {
          // A focused layer's arrows move it; the board's own pan the view.
          const layer = (event.target as Element | null)?.closest?.<HTMLElement>("[data-layer]");
          if (layer) api.move.keydown(event as KeyboardEvent, layer.dataset.layer!);
          if (!event.defaultPrevented && !typing(event) && !(event.target as Element)?.closest(".ce-markup")) api.viewport.keydown(event as KeyboardEvent);
        },
        pointerdown: (e, { el, api, store }) => {
          const event = e as PointerEvent;
          const { tool, panning, editing } = store.get();
          if (event.button === 1 || tool === "hand" || panning) return api.viewport.pointerdown(event);
          if (event.button !== 0 || !el || tool === "Ask") return;
          // Pen and Pencil presses are taken before they reach here, by the vector tools.
          if (tool !== "select") return api.startDrawing(event, el);
          // The nearest layer is the one pressed, a nested one before its frame.
          const layer = (event.target as Element).closest<HTMLElement>("[data-layer]");
          if (editing && editing !== layer?.dataset.layer && (layer || event.target === el)) blurEditing(el, editing);
          if (layer && el.contains(layer)) {
            const key = layer.dataset.layer!;
            if (editing === key) return;
            store.set({ editing: null });
            api.press(event, key);
            return api.move.pointerdown(event, key, layer);
          }
          // Handles and overlays take their own presses; only empty board starts a lasso.
          if (event.target !== el) return;
          store.set({ editing: null, ...(!event.shiftKey && { selected: [] }) });
          api.lassoFrom(event, el);
        },
        pointermove: (e, { api }) => void (api.followLasso(e as PointerEvent, false) || api.followDrawing(e as PointerEvent, false)),
        pointerup: (e, { api }) => void (api.followLasso(e as PointerEvent, true) || api.followDrawing(e as PointerEvent, true)),
        pointercancel: (_e, { api }) => {
          api.cancelDraw();
          api.cancelLasso();
        },
        dblclick: (event, { api, store }) => {
          const layer = (event.target as Element).closest<HTMLElement>("[data-layer]");
          if (layer && byId(store.get().doc).get(layer.dataset.layer!)?.kind === "Text") api.edit(layer.dataset.layer!);
        },
        pointerover: (event, { api, store }) => {
          const key = (event.target as Element).closest("[data-layer]")?.getAttribute("data-layer") ?? null;
          if (store.get().hovered !== key) api.setHovered(key);
        },
        pointerleave: (_event, { api }) => api.setHovered(null),
      },
    }),
    // The outline of a layer being dragged out, drawn in canvas units inside the world.
    draft: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State) => {
        const g = s.drawing && draftShape(s.drawing, s.viewport.zoom);
        return g
          ? { style: `position:absolute;left:${g.x}px;top:${g.y}px;width:${g.width}px;height:${g.height}px;overflow:visible;pointer-events:none`, viewBox: `0 0 ${g.width} ${g.height}` }
          : { style: "display:none" };
      }),
    }),
    draftPath: slot({
      attrs: () => ({}),
      live: live((s: State) => ({ d: (s.drawing && draftShape(s.drawing, s.viewport.zoom)?.d) || "M0 0" })),
    }),
    // The transform alone, never the SDK's `viewport.style`: that also sets `--canvas-zoom`, an
    // inherited custom property, so every zoom step restyled every layer on the page (CBN-352).
    world: slot({
      attrs: () => ({ style: css({ position: "absolute", left: "0", top: "0" }) }),
      live: live((s: State) => ({ style: `transform:translate(${s.viewport.x}px,${s.viewport.y}px) scale(${s.viewport.zoom});transform-origin:0 0` })),
    }),
    // What draws at a constant screen size reads the zoom here, beside the layers rather than above
    // them. The overlays sit beside the world, not in it, so they take its transform themselves.
    overlays: slot({
      attrs: () => ({}),
      live: live((s: State) => ({
        style: `transform:translate(${s.viewport.x}px,${s.viewport.y}px) scale(${s.viewport.zoom});transform-origin:0 0;--canvas-zoom:${s.viewport.zoom}`,
      })),
    }),
    zoom: slot({
      attrs: () => ({}),
      live: live((s: State) => ({ "data-zoom": Math.round(s.viewport.zoom * 100) + "%" })),
    }),
    lasso: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State) => ({
        style: s.lasso?.moved
          ? `position:absolute;pointer-events:none;left:${s.lasso.left}px;top:${s.lasso.top}px;width:${s.lasso.right - s.lasso.left}px;height:${s.lasso.bottom - s.lasso.top}px`
          : "display:none",
      })),
    }),
    // Overlays read the board rather than the document, so auto layout, hug sizes and drafts
    // in flight all show as drawn. Layers bind before overlays, so their live styles land first.
    outline: slot<{ value: string }>({
      props: { value: "string" },
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api, key }) => {
        const f = s.selected.length > 1 ? api.frameOf(key) : undefined;
        return { style: f ? frameCss(f) : "display:none" };
      }),
    }),
    // The agent's own selection, in its colour with its name, apart from the reader's.
    agentSelection: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api }) => {
        const f = s.agent && s.agentTarget ? api.frameOf(s.agentTarget) : undefined;
        return f
          ? { style: frameCss(f) + `;--agent:${s.agent!.color}`, "data-name": s.agent!.name }
          : { style: "display:none", "data-name": undefined };
      }),
    }),
    agentCursor: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api }) => {
        const f = s.agentTarget ? api.frameOf(s.agentTarget) : undefined;
        return s.agent && f
          ? { style: css({ left: f.left + f.width * 0.6 + "px", top: f.top + f.height * 0.6 + "px", "--agent": s.agent.color }), "data-name": s.agent.name }
          : { style: "display:none", "data-name": undefined };
      }),
    }),
    hover: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api }) => {
        const f = s.hovered && !s.selected.includes(s.hovered) && !s.moving && !s.resizing && !s.lasso ? api.frameOf(s.hovered) : undefined;
        return { style: f ? frameCss(f) : "display:none" };
      }),
    }),
    // A top-level frame's name above its corner, as Figma draws it. The box is the frame's own, so
    // the name turns with it; only the name takes presses, which select and drag the frame.
    frameName: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (s: State, { key }) => ({ "aria-hidden": "true", "data-selected": s.selected.includes(key) ? "" : undefined }),
      bind: (_el, { api, key }) => () => api.forgetName(key),
      live: live((s: State, { api, key }) => {
        // The agent's name chip takes the same corner while it works on this frame.
        const f = s.agent && s.agentTarget === key ? undefined : api.nameBox(s, key);
        return { style: f ? frameCss(f) : "display:none" };
      }),
      on: {
        pointerdown: (e, { api, key, store }) => {
          const event = e as PointerEvent;
          const { tool, panning, editing } = store.get();
          const layer = api.element(key);
          if (event.button !== 0 || tool !== "select" || panning || !layer) return;
          if (editing && editing !== key) blurEditing(layer, editing);
          store.set({ editing: null });
          api.press(event, key);
          api.move.pointerdown(event, key, layer);
        },
        // After the board's pointerover, which finds no layer under the name and clears the hover.
        pointerenter: (_event, { api, key }) => api.setHovered(key),
      },
    }),
    selection: slot({
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api }) => {
        const f = s.selected.length && !s.lasso ? api.selectionFrame(s) : undefined;
        return f ? { style: frameCss(f), "data-size": api.sizeLabel(s, f) } : { style: "display:none", "data-size": undefined };
      }),
    }),
    guide: slot<{ value: string }>({
      props: { value: "string" },
      attrs: () => ({ "aria-hidden": "true" }),
      live: live((s: State, { api, key }) => {
        const line = api.lines(s)[Number(key)];
        if (!line) return { style: "display:none", "data-kind": undefined, "data-axis": undefined, "data-label": undefined };
        const vertical = Math.abs(line.x1 - line.x2) < Math.abs(line.y1 - line.y2);
        return {
          "data-kind": line.kind,
          "data-axis": vertical ? "y" : "x",
          "data-label": line.label,
          style: css({
            left: Math.min(line.x1, line.x2) + "px",
            top: Math.min(line.y1, line.y2) + "px",
            width: Math.abs(line.x2 - line.x1) + "px",
            height: Math.abs(line.y2 - line.y1) + "px",
          }),
        };
      }),
    }),
    handle: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (_s: State, { key, api }) => ({
        type: "button",
        "aria-label": `Resize ${key}`,
        ...api.resize.handleAttrs(key as ResizeHandle),
      }),
      on: {
        pointerdown: (event, { el, api, key, store }) => {
          const target = store.get().selected[0];
          if (el && target) api.resize.pointerdown(event as PointerEvent, target, key as ResizeHandle, el);
        },
        keydown: (event, { api, key, store }) => {
          const target = store.get().selected[0];
          if (target && api.resize.keydown(event as KeyboardEvent, target, key as ResizeHandle)) event.preventDefault();
        },
      },
    }),
    tree: slot({
      // `rev` before `rows` and `doc`, for the reason on `derive`; the tree reads it first.
      state: (s: State, { api }) => ({ rev: s.rev, rows: api.shown(s), selected: s.selected, doc: s.doc }),
      attrs: () => ({ "aria-label": "Layers" }),
    }),
    row: slot<{ value: string }>({
      props: { value: "string" },
      attrs: (s: State, { key, api }) => ({
        tabindex: "0",
        "data-row": key,
        "data-selected": s.selected.includes(key) ? "" : undefined,
        "data-moving": api.tree.moving(s, key) ? "" : undefined,
      }),
      live: live((s: State, { key }) => ({ "data-hovered": s.hovered === key ? "" : undefined })),
      bind: (el, part) => part.api.tree.bind(el, part.key),
      on: {
        pointerdown: (event, { api, key }) => {
          // The fold chevron opens and closes; it neither selects nor drags.
          if ((event.target as Element).closest?.("[data-fold]")) return;
          api.press(event as PointerEvent, key);
          api.tree.pointerdown(event as PointerEvent, key);
        },
        pointerenter: (_event, { api, key }) => api.setHovered(key),
        pointerleave: (_event, { api }) => api.setHovered(null),
        keydown: (event, { api, key }) => {
          if (api.tree.keydown(event as KeyboardEvent, key) || api.foldKey(event as KeyboardEvent, key)) event.preventDefault();
        },
      },
    }),
  }),
});
