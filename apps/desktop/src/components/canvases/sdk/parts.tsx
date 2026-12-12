import { shortcutCaps } from "@/lib/platform";
import { createContext, memo, startTransition, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import { Toolbar, ToolbarButton, ToolbarGroup, ToolbarSeparator } from "@ui-sdk/react/toolbar";
import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle";
import { NumberInput, NumberInputControl, NumberInputScrubArea } from "@ui-sdk/react/number-input";
import { Select, SelectContent, SelectItem, SelectList, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  Atom,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Circle,
  Frame,
  Group,
  Hand,
  Maximize,
  MoveUpRight,
  Pencil,
  MousePointer2,
  PenTool,
  Plus,
  Redo2,
  RotateCw,
  Slash,
  Square,
  SquareDashedMousePointer,
  Star as StarIcon,
  Triangle,
  Type,
  Undo2,
  Video,
  Lasso as LassoIcon,
  PaintBucket,
  Spline,
  Scissors,
  Eraser,
  X,
  type LucideIcon,
} from "lucide-react";
import { createVectorEdit, useVectorEdit, VectorEdit, type EditTool } from "../vectorEditState";
import { mirrorOf, networkOf, setMirror, translateVertices, type Mirror, type Network } from "../vectorNetwork";
import { networkLayer, rotate as turn, sub as minus } from "../vectorEdit";
import { GridOutline18 } from "@/components/icons/nucleo";
import { FlowFreeIcon, FlowHorizontalIcon, FlowVerticalIcon } from "@/components/icons/FlowIcons";
import { boardLayerStyle, degrees, percent, pixels, resolve, uid, type Document, type Layer } from "@/components/canvases/document";
import {
  columnsValue,
  flowOf,
  gridColumns,
  padValue,
  sides,
  sizingOf,
  type Axis,
  type Flow,
  type Place,
  type Sizing,
} from "@/components/canvases/layoutModel";
import { canvasEditor, guideSlots, handles, hugePage, type CanvasEditorOptions, type Tool } from "./primitive";
import { captureBoard } from "./captureBoard";
import { intersects, paintBounds, type Area } from "./paintBounds";
import { nextArea } from "./drawnArea";
import { VectorTools } from "./VectorTools";
import { changeShapeCount } from "../shapeTools";
import { ancestorsOf, byId, childrenOf, inFlow, sized, soleLayer, update, type ShownRow } from "./doc";
import { plainText, selectionIn, withoutFiller } from "./editableText";
import { editText, segments, spanStyle } from "../textRuns.js";
import { TypographySection } from "../InspectorTypography";
import { CanvasAsk } from "../CanvasAsk";
import { CanvasMarkup, type Snapshot } from "../CanvasMarkup";
import { CanvasCommentTarget } from "@/lib/canvasChat";
import type { CanvasFile } from "@/lib/canvasFile";
import { InspectorAppearance, PageAppearance } from "../InspectorAppearance";
import { countLabel, MultiLayerInspector } from "../MultiLayerInspector";
import { PageList } from "../PageList";
import { pageLayers } from "../pageLayers";
import { VectorShape } from "../VectorShape";
import "../editor.css";
import "./editor.css";

const glyph = { Frame, Vector: PenTool, Rectangle: Square, Text: Type, Video, React: Atom };
const flowGlyph = { free: FlowFreeIcon, vertical: FlowVerticalIcon, horizontal: FlowHorizontalIcon, grid: GridOutline18 } satisfies Record<Flow, unknown>;
type ToolItem = { tool: Tool; label: string; key: string; Icon: LucideIcon };
// A slot with several tools shows the one last picked, and a menu for the rest.
const toolSlots: { label: string; items: ToolItem[] }[] = [
  { label: "Move", items: [{ tool: "select", label: "Move", key: "V", Icon: MousePointer2 }] },
  { label: "Hand", items: [{ tool: "hand", label: "Hand", key: "H", Icon: Hand }] },
  { label: "Frame", items: [{ tool: "Frame", label: "Frame", key: "F", Icon: Frame }] },
  {
    label: "Shapes",
    items: [
      { tool: "Rectangle", label: "Rectangle", key: "R", Icon: Square },
      { tool: "Line", label: "Line", key: "L", Icon: Slash },
      { tool: "Arrow", label: "Arrow", key: "⇧L", Icon: MoveUpRight },
      { tool: "Ellipse", label: "Ellipse", key: "O", Icon: Circle },
      { tool: "Polygon", label: "Polygon", key: "", Icon: Triangle },
      { tool: "Star", label: "Star", key: "", Icon: StarIcon },
    ],
  },
  {
    label: "Drawing",
    items: [
      { tool: "Pen", label: "Pen", key: "P", Icon: PenTool },
      { tool: "Pencil", label: "Pencil", key: "⇧P", Icon: Pencil },
    ],
  },
  { label: "Text", items: [{ tool: "Text", label: "Text", key: "T", Icon: Type }] },
  { label: "Ask", items: [{ tool: "Ask", label: "Ask", key: "C", Icon: SquareDashedMousePointer }] },
];

/** A shortcut as key caps, written the way the menus show it: "⌥⌘G" draws ⌥, ⌘ and G. */
export function Shortcut({ keys }: { keys: string }) {
  return shortcutCaps(keys).map((k, i) => <Kbd key={i}>{k}</Kbd>);
}

type Api = ReturnType<typeof usePrimitive<typeof canvasEditor>>["api"];

export type CanvasSdkApi = Api;

type Shown = { doc: Document; page: string; tool: Tool; selected: string[]; editing: string | null; notice: string; api: Api; locked: boolean };
const EditorState = createContext<Shown | null>(null);
/** The video whose controls show: the one selected, with the Move tool. */
const ControlledVideo = createContext<string | null>(null);
const useEditor = () => {
  const state = useContext(EditorState);
  if (!state) throw Error("Canvas editor parts render inside EditorRoot.");
  return state;
};

/**
 * The editor's root: it holds the primitive, and the three regions below read it. They are
 * separate components because the app's shell owns where each one sits — the nav rides the
 * shell's sidebar, the inspector comes and goes — while one store still joins them.
 */
export function EditorRoot({
  document,
  onDocumentChange,
  onUndo,
  onRedo,
  locked = false,
  canAsk,
  view,
  openLayers,
  onOpenLayersChange,
  apiRef,
  children,
  ...props
}: CanvasEditorOptions & { apiRef?: MutableRefObject<Api | null>; children: ReactNode } & Omit<ComponentProps<"section">, "children" | "className" | "style"> & {
    className?: string;
  }) {
  const handle = usePrimitive(canvasEditor, { document, onDocumentChange, onUndo, onRedo, locked, canAsk, view, openLayers, onOpenLayersChange });
  const api = handle.api;
  const [vectorEdit] = useState(createVectorEdit);
  if (apiRef) apiRef.current = api;
  return usePart(
    handle,
    "root",
    {},
    {
      ...props,
      children: (state) => (
        <EditorState.Provider value={{ ...state, api, locked }}>
          <VectorEdit.Provider value={vectorEdit}>{children}</VectorEdit.Provider>
        </EditorState.Provider>
      ),
    },
    "section",
  );
}

/** Pages and the layers tree. */
export function EditorNav() {
  const { doc, page, api, locked } = useEditor();
  return (
    <>
      <Pages doc={doc} page={page} api={api} locked={locked} />
      <LayerList />
    </>
  );
}

/**
 * The board under its tool bar. `history` says which of undo and redo have a step to take;
 * `extra` adds the host's own buttons after the tools.
 */
export function EditorStage({ history, file, extra }: { file: CanvasFile; history: { undo: boolean; redo: boolean }; extra?: ReactNode }) {
  const { tool, api, locked, doc, editing } = useEditor();
  const pointEditing = !!editing && !!byId(doc).get(editing)?.path;
  return (
    <>
      {tool !== "Ask" && <Tools tool={tool} history={locked ? { undo: false, redo: false } : history} locked={locked} api={api} extra={extra} />}
      {pointEditing && tool !== "Ask" && <VectorEditBar tool={tool} api={api} locked={locked} />}
      <Board file={file} />
    </>
  );
}

/**
 * The inspector. While the document is locked it still shows the selection's values, and takes no
 * input. `actions` sit beside one selected layer's kind: what the host can do with it, like export.
 */
export function EditorInspector({ actions }: { actions?: ReactNode }) {
  const { doc, page, selected, api, locked, editing } = useEditor();
  return (
    <div className="cs-inspector-body" inert={locked}>
      <Inspector key={locked ? "locked" : "editable"} doc={doc} page={page} selected={selected} editing={editing} api={api} actions={actions} />
    </div>
  );
}

/** Why the editor refused the last structural edit, until the next edit lands. */
export function EditorNotice() {
  const { notice } = useEditor();
  return notice ? <p className="cs-notice" role="alert">{notice}</p> : null;
}

/** The editor's document, page, selection, tool and lock, for a host acting on them from outside the board. */
export function useEditorState() {
  const { doc, page, selected, tool, locked, notice, api } = useEditor();
  return { doc, page, selected, tool, locked, notice, api };
}

/** The pages of the open document and which one shows, for a host drawing its own page switch. */
export function useEditorPages() {
  const { doc, page, api } = useEditor();
  return { pages: doc.pages, page, setPage: api.setPage };
}

/**
 * The page list: icons, dividers, drag or ⌥↑↓ to reorder, double-click to rename.
 * During a preview its edits bounce off the locked editor, and switching pages still works.
 */
function Pages({ doc, page, api, locked }: { doc: Document; page: string; api: Api; locked: boolean }) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const rename = (id: string | null) => setRenaming(locked ? null : id);
  return (
    <section className="cs-section cs-pages-section">
      <div className="cs-section-head">
        <h2>Pages</h2>
        <IconAction
          label="Add page"
          disabled={locked}
          onClick={() => {
            const p = { id: uid(), name: "Page " + (doc.pages.length + 1), background: "#282828" };
            api.write((d) => ({ ...d, pages: [...d.pages, p] }));
            api.setPage(p.id);
            rename(p.id);
          }}
        >
          <Plus size={14} />
        </IconAction>
      </div>
      <PageList doc={doc} active={page} change={api.write} activate={api.setPage} renaming={locked ? null : renaming} rename={rename} />
    </section>
  );
}

function Tools({ tool, history, locked, api, extra }: { tool: Tool; history: { undo: boolean; redo: boolean }; locked: boolean; api: Api; extra?: ReactNode }) {
  const target = useContext(CanvasCommentTarget);
  const [picks, setPicks] = useState<Record<string, Tool>>({});
  // A key picks a tool too, and the slot should show it.
  useEffect(() => {
    const slot = toolSlots.find((s) => s.items.length > 1 && s.items.some((i) => i.tool === tool));
    if (slot) setPicks((p) => (p[slot.label] === tool ? p : { ...p, [slot.label]: tool }));
  }, [tool]);
  const off = (t: Tool) => (locked && t !== "select" && t !== "hand") || (t === "Ask" && !target);
  return (
    <Toolbar className="cs-toolbar" aria-label="Canvas tools">
      <ToggleGroup value={[tool]} onValueChange={(v) => v[0] && api.setTool(v[0] as Tool)} className="cs-tool-group">
        {toolSlots.map((slot) => {
          const { tool: t, label, key, Icon } = slot.items.find((i) => i.tool === (picks[slot.label] ?? tool)) ?? slot.items[0];
          const button = (
            <Tooltip key={slot.label}>
              <TooltipTrigger asChild>
                <Toggle value={t} aria-label={label} className="cs-tool" disabled={off(t)}>
                  <Icon size={16} />
                </Toggle>
              </TooltipTrigger>
              <TooltipContent>
                {label} {key && <Shortcut keys={key} />}
              </TooltipContent>
            </Tooltip>
          );
          if (slot.items.length === 1) return button;
          return (
            <span key={slot.label} className="cs-tool-slot" role="group" aria-label={slot.label}>
              {button}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="cs-tool-more" aria-label={slot.label + " tools"} disabled={locked}>
                    <ChevronDown size={11} />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="bottom" sideOffset={8} collisionPadding={8} className="w-max min-w-0" aria-label={slot.label + " tools"}>
                  <DropdownMenuRadioGroup value={t}>
                    {slot.items.map((item) => (
                      <DropdownMenuRadioItem key={item.tool} value={item.tool} onSelect={() => api.setTool(item.tool)}
                        className="pl-7 pr-2 [&_[data-slot=dropdown-menu-radio-item-indicator]]:left-1.5 [&_[data-slot=dropdown-menu-radio-item-indicator]]:right-auto">
                        <item.Icon size={14} />
                        {item.label}
                        {item.key && <KbdGroup className="ml-auto"><Shortcut keys={item.key} /></KbdGroup>}
                      </DropdownMenuRadioItem>
                    ))}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </span>
          );
        })}
      </ToggleGroup>
      {extra && <ToolbarGroup className="cs-tool-group">{extra}</ToolbarGroup>}
      <ToolbarSeparator className="cs-tool-sep" />
      <ToolbarGroup className="cs-tool-group">
        <ToolbarButton className="cs-tool" aria-label="Undo" disabled={!history.undo} onClick={() => api.undo()}>
          <Undo2 size={16} />
        </ToolbarButton>
        <ToolbarButton className="cs-tool" aria-label="Redo" disabled={!history.redo} onClick={() => api.redo()}>
          <Redo2 size={16} />
        </ToolbarButton>
        <ToolbarButton
          className="cs-tool"
          aria-label="Zoom to fit"
          onClick={() => {
            const { doc, page } = api.view();
            const count = doc.elements.filter((l) => l.page === page).length;
            if (count > hugePage && !window.confirm(`This page has ${count.toLocaleString()} layers. Fitting them all on screen draws every one, which is slow. Fit anyway?`)) return;
            api.fit();
          }}
        >
          <Maximize size={16} />
        </ToolbarButton>
      </ToolbarGroup>
      <Zoom />
    </Toolbar>
  );
}

const editTools: { tool: EditTool; label: string; hint?: ReactNode; Icon: LucideIcon }[] = [
  { tool: "move", label: "Move", hint: <Shortcut keys="V" />, Icon: MousePointer2 },
  { tool: "lasso", label: "Lasso", hint: <Shortcut keys="Q" />, Icon: LassoIcon },
  { tool: "paint", label: "Paint", hint: <Shortcut keys="B" />, Icon: PaintBucket },
  { tool: "bend", label: "Bend", hint: <>hold <Shortcut keys="⌘" /></>, Icon: Spline },
  { tool: "cut", label: "Cut", Icon: Scissors },
  { tool: "erase", label: "Erase", Icon: Eraser },
];

/** Point editing's own tools, under the main bar while a vector is open for editing, as Figma's edit bar. */
function VectorEditBar({ tool, api, locked }: { tool: Tool; api: Api; locked: boolean }) {
  const [state, store] = useVectorEdit();
  return (
    <Toolbar className="cs-toolbar cs-vector-bar" aria-label="Vector edit tools">
      <ToggleGroup
        value={tool === "Pen" ? [] : [state.tool]}
        onValueChange={(v) => {
          if (!v[0]) return;
          store.set({ tool: v[0] as EditTool });
          if (tool !== "select") api.setTool("select");
        }}
        className="cs-tool-group"
      >
        {editTools.map(({ tool: t, label, hint, Icon }) => (
          <Tooltip key={t}>
            <TooltipTrigger asChild>
              <Toggle value={t} aria-label={label} className="cs-tool cs-tool-labelled" disabled={locked}>
                <Icon size={15} />
                <span>{label}</span>
              </Toggle>
            </TooltipTrigger>
            <TooltipContent>
              {label} {hint}
            </TooltipContent>
          </Tooltip>
        ))}
      </ToggleGroup>
      <ToolbarSeparator className="cs-tool-sep" />
      <Tooltip>
        <TooltipTrigger asChild>
          <ToolbarButton className="cs-tool" aria-label="Done" onClick={() => api.edit(null)}>
            <X size={16} />
          </ToolbarButton>
        </TooltipTrigger>
        <TooltipContent>
          Done <Shortcut keys="⏎" />
        </TooltipContent>
      </Tooltip>
    </Toolbar>
  );
}

function Zoom() {
  return usePart(canvasEditor, "zoom", {}, { className: "cs-zoom" }, "span");
}

function Board({ file }: { file: CanvasFile }) {
  const { doc, page, tool, selected, editing, api, locked } = useEditor();
  // Memoized so a selection or tool change leaves every layer's props, and its memo, alone.
  const children = useMemo(() => childrenOf(doc, page), [doc, page]);
  const roots = useMemo(() => (children.get(null) ?? []).map(layer => ({
    layer, bounds: paintBounds(layer, children, doc.tokens),
  })), [children, doc.tokens]);
  const board = useRef<HTMLDivElement>(null);
  const area = useDrawnArea(api, board);
  const layers = useRef<HTMLDivElement>(null);
  useCrispLayers(api, layers);
  // Only the top-level layers near the screen are drawn, as Paper draws its canvas; a layer
  // being worked on stays, so its overlays and drags always have an element to measure.
  // The walk over the page runs when the view moves or the document changes; a selection only
  // adds its own layers to what is already in view.
  const inView = useMemo(() => new Set(area
    ? roots.filter(({ bounds }) => intersects(bounds, area)).map(({ layer }) => layer.id)
    : []), [roots, area]);
  const drawn = useMemo(() => {
    const kept = new Set((editing ? [...selected, editing] : selected).map(id => ancestorsOf(doc, id).at(-1) ?? id));
    return (children.get(null) ?? []).filter((l) => inView.has(l.id) || kept.has(l.id));
  }, [children, doc, inView, selected, editing]);
  const capture = useCallback<Snapshot>((board, view, page, rect, pin) => {
    const left = (rect.x - view.x) / view.zoom, top = (rect.y - view.y) / view.zoom;
    const area = { left, top, right: left + Math.ceil(rect.width) / view.zoom, bottom: top + Math.ceil(rect.height) / view.zoom };
    const layers = roots.filter(({ bounds }) => intersects(bounds, area)).map(({ layer }) => layer);
    return captureBoard(layers, (missing) => missing.map(layer =>
      <LayerNode key={layer.id} layer={layer} doc={doc} childMap={children} editing={null} />,
    ), board, view, page, rect, pin);
  }, [roots, children, doc]);
  const currentPage = doc.pages.find((p) => p.id === page);
  const background = currentPage && `color-mix(in srgb, ${resolve(currentPage.background, doc.tokens)} ${percent(resolve(currentPage.opacity ?? "100%", doc.tokens))}, transparent)`;
  const leaveAsk = useCallback(() => api.setTool("select"), [api]);
  const single = selected.length === 1 && !editing;
  function hit(x: number, y: number) {
    const root = board.current;
    if (!root) return null;
    const origin = root.getBoundingClientRect();
    const el = document.elementsFromPoint(origin.left + x, origin.top + y)
      .find(node => node.hasAttribute("data-layer") && root.contains(node));
    const layer = el && byId(doc).get(el.getAttribute("data-layer")!);
    if (!el || !layer) return null;
    const box = el.getBoundingClientRect();
    return { target: { kind: "element" as const, selector: layer.id, tag: layer.kind, text: layer.name },
      rect: { x: box.left - origin.left, y: box.top - origin.top, width: box.width, height: box.height } };
  }
  // After every render the layers are where React drew them, so overlays measure again.
  useLayoutEffect(() => api.relayout());
  return usePart(
    canvasEditor,
    "board",
    {},
    {
      ref: board,
      className: "cs-board",
      style: { background },
      children: (
        <>
          <World>
            <ControlledVideo.Provider value={tool === "select" && soleLayer(doc, selected)?.kind === "Video" ? selected[0] : null}>
              {/* A layer of their own, so a change to the overlays above never repaints every layer. */}
              <div ref={layers} className="cs-layers">
              {drawn.map((layer) => (
                <LayerNode key={layer.id} layer={layer} doc={doc} childMap={children} editing={editing} api={api} />
              ))}
              </div>
            </ControlledVideo.Provider>
          </World>
          <OverlayLayer>
            {drawn.map((l) => l.kind === "Frame" && !l.group && <FrameName key={l.id} id={l.id} name={l.name} />)}
            {/* Overlays measure layers after the layers' own live styles apply, which holds while
                they bind later; remounting them when the layer set changes keeps that order. */}
            <Overlays key={doc.elements.length + page} selected={selected} handles={single} />
            <Draft />
          </OverlayLayer>
          <Lasso />
          <VectorTools board={board} doc={doc} page={page} tool={tool} selected={selected} editing={editing} locked={locked} api={api} />
          {currentPage && <>
            <CanvasMarkup capture={capture} key={page} page={currentPage} change={api.write} camera={api.camera} reference={false} readOnly={locked} />
            <CanvasAsk locked={locked} capture={capture} board={board} primary active={tool === "Ask" && !locked} setTool={leaveAsk}
              file={file} page={currentPage} camera={api.camera} hit={hit} />
          </>}
        </>
      ),
    },
    "div",
  );
}

/**
 * Redraws the layers at the zoom the camera settled on. Their own compositing layer (`will-change:
 * transform`) keeps the bitmap it was first drawn at, so a zoom stretched it and vectors went soft;
 * dropping the hint for a frame makes the browser draw a fresh one at the current scale.
 */
function useCrispLayers(api: Api, layers: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    let drawnAt = api.camera.get().zoom,
      timer: ReturnType<typeof setTimeout> | undefined,
      frame = 0;
    const off = api.camera.subscribe(() => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const zoom = api.camera.get().zoom;
        const el = layers.current;
        // A bitmap drawn larger stays sharp shrunk, so zooming out costs no redraw until it is
        // so far out that the oversized bitmap is the waste. Each redraw paints the page twice.
        if (!el || (zoom <= drawnAt && zoom >= drawnAt / 4)) return;
        drawnAt = zoom;
        el.style.willChange = "auto";
        // Two frames: the first paints without the layer, the second brings it back at this scale.
        frame = requestAnimationFrame(() => (frame = requestAnimationFrame(() => (el.style.willChange = ""))));
      }, 150);
    });
    return () => {
      off();
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      if (layers.current) layers.current.style.willChange = "";
    };
  }, [api, layers]);
}

/**
 * The part of the page worth drawing: the screen and half a screen past each edge. It moves only when
 * the screen leaves it, so a pan re-renders the board once in a while rather than every frame.
 */
function useDrawnArea(api: Api, board: RefObject<HTMLDivElement | null>) {
  const [area, setArea] = useState<Area | null>(null);
  useEffect(() => {
    let queued = false,
      zoom = api.viewport.get().zoom,
      still: ReturnType<typeof setTimeout> | undefined;
    const check = (settled = false) => {
      queued = false;
      const v = api.viewport.visible();
      const w = v.right - v.left,
        h = v.bottom - v.top;
      if (!(w > 0 && h > 0)) return;
      const zoomed = api.viewport.get().zoom !== zoom;
      zoom = api.viewport.get().zoom;
      setArea((a) => nextArea(a, v, { zoomed, settled }));
    };
    // A microtask rather than a frame: a hidden pane runs no frames, and checks pan in one. A
    // transition, so React draws a zoom-out's thousands of new layers over several frames rather
    // than holding one for all of them; the board shows what it had meanwhile.
    const later = () => {
      if (!queued) queueMicrotask(() => startTransition(() => check()));
      queued = true;
      clearTimeout(still);
      still = setTimeout(() => startTransition(() => check(true)), 200);
    };
    const off = api.camera.subscribe(later);
    const resize = new ResizeObserver(later);
    if (board.current) resize.observe(board.current);
    check(true);
    return () => {
      off();
      resize.disconnect();
      clearTimeout(still);
    };
  }, [api, board]);
  return area;
}

function Overlays({ selected, handles: withHandles }: { selected: string[]; handles: boolean }) {
  return (
    <>
      <Hover />
      {selected.length > 1 && selected.map((id) => <Outline key={id} id={id} />)}
      <Selection>{withHandles && handles.map((h) => <Handle key={h} h={h} />)}</Selection>
      <AgentSelection />
      <AgentCursor />
      {Array.from({ length: guideSlots }, (_, i) => (
        <Guide key={i} i={i} />
      ))}
    </>
  );
}

function World({ children }: { children: ReactNode }) {
  return usePart(canvasEditor, "world", {}, { className: "cs-world", children }, "div");
}

function OverlayLayer({ children }: { children: ReactNode }) {
  return usePart(canvasEditor, "overlays", {}, { className: "cs-overlays", children }, "div");
}

function Draft() {
  return usePart(canvasEditor, "draft", {}, { className: "cs-draft", children: <DraftPath /> }, "svg");
}

function DraftPath() {
  return usePart(canvasEditor, "draftPath", {}, {}, "path");
}

function Lasso() {
  return usePart(canvasEditor, "lasso", {}, { className: "cs-lasso" }, "div");
}

function Hover() {
  return usePart(canvasEditor, "hover", {}, { className: "cs-outline cs-hover" }, "div");
}

function Outline({ id }: { id: string }) {
  return usePart(canvasEditor, "outline", { value: id }, { className: "cs-outline" }, "div");
}

function AgentSelection() {
  return usePart(canvasEditor, "agentSelection", {}, { className: "cs-agent-selection" }, "div");
}

/** The agent's pointer: an arrow and its name, kept the same size at any zoom. */
function AgentCursor() {
  return usePart(
    canvasEditor,
    "agentCursor",
    {},
    {
      className: "cs-agent-cursor",
      children: (
        <svg width="18" height="20" viewBox="0 0 18 20" aria-hidden>
          <path d="M1.5 1.5 16 10.2l-6.4 1.4-3.3 6.4z" fill="var(--agent)" stroke="white" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
      ),
    },
    "div",
  );
}

function FrameName({ id, name }: { id: string; name: string }) {
  return usePart(canvasEditor, "frameName", { value: id }, { className: "cs-frame-name", children: <span>{name}</span> }, "div");
}

function Selection({ children }: { children: ReactNode }) {
  return usePart(canvasEditor, "selection", {}, { className: "cs-selection", children }, "div");
}

function Guide({ i }: { i: number }) {
  return usePart(canvasEditor, "guide", { value: String(i) }, { className: "cs-guide" }, "div");
}

function Handle({ h }: { h: string }) {
  return usePart(canvasEditor, "handle", { value: h }, { className: "cs-handle" }, "button");
}

/** One layer and its subtree as the board draws it; with no `api` it is a still, as a capture or a thumbnail wants. */
export const LayerNode = memo(function LayerNode({
  layer,
  doc,
  childMap,
  editing,
  api,
}: {
  layer: Layer;
  doc: Document;
  childMap: Map<string | null, Layer[]>;
  editing: string | null;
  api?: Api;
}) {
  const flow = inFlow(doc, layer);
  const style = useMemo((): CSSProperties => {
    const base = boardLayerStyle(layer, doc.tokens, flow);
    // Drags write --resize-* and translate; the committed box is only the fallback.
    return {
      ...base,
      left: flow ? undefined : `var(--resize-x, ${layer.x}px)`,
      top: flow ? undefined : `var(--resize-y, ${layer.y}px)`,
      width: sized(layer, "width") ? `var(--resize-width, ${layer.style.width})` : base.width,
      height: sized(layer, "height") ? `var(--resize-height, ${layer.style.height})` : base.height,
    };
  }, [layer, doc.tokens, flow]);
  const children = useMemo(
    () => (
      <>
        {layer.kind === "Text" && <TextBody layer={layer} editing={editing === layer.id} api={api} />}
        {layer.kind === "Vector" && layer.path && <VectorShape layer={layer} tokens={doc.tokens} className="cs-vector" />}
        {layer.kind === "React" && <span className="cs-placeholder">React · {layer.name}</span>}
        {layer.kind === "Video" && (api
          ? <VideoBody key={layer.video} layer={layer} />
          : layer.poster && <img className="cs-video" src={layer.poster} alt="" />)}
        {(childMap.get(layer.id) ?? []).map((child) => (
          <LayerNode key={child.id} layer={child} doc={doc} childMap={childMap} editing={editing} api={api} />
        ))}
      </>
    ),
    [layer, doc, childMap, editing, api],
  );
  const sizesItself = !sized(layer, "width") || !sized(layer, "height");
  const attach = useCallback((el: HTMLDivElement | null) => (el ? api?.attach(el, layer.id, sizesItself) : undefined), [api, layer.id, sizesItself]);
  return (
    <div ref={attach} className="cs-layer" style={style} tabIndex={-1} data-layer={layer.id} data-kind={layer.kind}>
      {children}
    </div>
  );
});

/** A video layer: its poster until played, and its controls while it is the one selected. */
function VideoBody({ layer }: { layer: Layer }) {
  const controls = useContext(ControlledVideo) === layer.id;
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (!controls) player.current?.pause();
  }, [controls]);
  useEffect(() => {
    const el = player.current;
    if (!el || !controls) return;
    // A press on the control bar works it rather than dragging the layer. Native, so it stops
    // before the layer's own listeners. The bar is measured in the video's own units, so the
    // press is taken back through the board's zoom and every rotation above the video.
    const press = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const world = el.closest(".cs-world");
      const zoom = (world && new DOMMatrix(getComputedStyle(world).transform).a) || 1;
      let turn = 0;
      for (let n: Element | null = el; n && !n.classList.contains("cs-world"); n = n.parentElement) turn += parseFloat(getComputedStyle(n).rotate) || 0;
      const a = (-turn * Math.PI) / 180,
        dx = e.clientX - (r.left + r.width / 2),
        dy = e.clientY - (r.top + r.height / 2);
      const y = (dx * Math.sin(a) + dy * Math.cos(a)) / zoom + el.offsetHeight / 2;
      if (y >= el.offsetHeight - Math.min(el.offsetHeight, 48)) e.stopPropagation();
    };
    el.addEventListener("pointerdown", press);
    return () => el.removeEventListener("pointerdown", press);
  }, [controls]);
  if (failed) return <span className="cs-placeholder" role="status">This video format can’t be played here.</span>;
  return (
    <video
      ref={player}
      className="cs-video"
      src={layer.video}
      poster={layer.poster}
      aria-label={layer.name}
      preload={layer.poster ? "metadata" : "auto"}
      playsInline
      controls={controls}
      onError={() => setFailed(true)}
    />
  );
}

/**
 * A text layer's content, its styled runs drawn as spans. Edited in place, each keystroke moves
 * the runs with the text through `editText`, the way the Typography box does, so a styled word
 * stays styled when the reader types around or inside it. The edit lands once, on blur.
 */
function TextBody({ layer, editing, api }: { layer: Layer; editing: boolean; api?: Api }) {
  const ref = useRef<HTMLSpanElement>(null);
  // The layer as typed so far; the DOM is the browser's while editing, so React stays out of it.
  const typed = useRef<Layer | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!editing || !el) return;
    typed.current = layer;
    let before: { start: number; end: number } | undefined;
    let composing = false;
    // React's onBeforeInput is a polyfill that skips deletions, so the native event is read.
    const remember = () => {
      if (!composing) before = selectionIn(el);
    };
    const apply = (e?: InputEvent) => {
      const prev = (typed.current ?? layer).text;
      const text = withoutFiller(plainText(el), prev, before, e);
      const caret = Math.min(selectionIn(el)?.end ?? text.length, text.length);
      typed.current = editText(typed.current ?? layer, text, caret, before);
    };
    // An input method rewrites its own unfinished text many times; counted step by step, each
    // rewrite would read as a separate edit and drag the runs. It lands once, as the word it made.
    const input = (e: Event) => {
      if (!composing && !(e as InputEvent).isComposing) apply(e as InputEvent);
    };
    const start = () => {
      before = selectionIn(el);
      composing = true;
    };
    const end = () => {
      composing = false;
      apply();
    };
    el.addEventListener("beforeinput", remember);
    el.addEventListener("input", input);
    el.addEventListener("compositionstart", start);
    el.addEventListener("compositionend", end);
    el.focus();
    getSelection()?.selectAllChildren(el);
    return () => {
      el.removeEventListener("beforeinput", remember);
      el.removeEventListener("input", input);
      el.removeEventListener("compositionstart", start);
      el.removeEventListener("compositionend", end);
    };
    // The layer is read once, when editing starts; later renders of it must not reset the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);
  return (
    <span
      // A fresh element when editing ends, so the spans React draws never meet the browser's edits.
      key={editing ? "editing" : "shown"}
      ref={ref}
      className="cs-text"
      contentEditable={editing ? "plaintext-only" : undefined}
      suppressContentEditableWarning
      onBlur={() => {
        const next = typed.current;
        typed.current = null;
        if (next && api && (next.text !== layer.text || next.runs !== layer.runs))
          api.write((d) => update(d, layer.id, (l) => ({ ...l, text: next.text, runs: next.runs })), layer.id + ":text");
        api?.edit(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") e.currentTarget.blur();
      }}
    >
      {layer.runs?.length ? segments(layer).map((s) => <span key={s.start} style={spanStyle(s.style)}>{s.text}</span>) : layer.text}
      {/* Wrapped text hides a trailing newline; a filler shows the empty line it makes. */}
      {layer.text.endsWith("\n") && <br />}
    </span>
  );
}

function LayerList() {
  const { api } = useEditor();
  return usePart(
    canvasEditor,
    "tree",
    {},
    {
      className: "cs-section cs-tree",
      children: (state) => {
        // Read first only so a new document is told apart cheaply; see `derive` in primitive.ts.
        void state.rev;
        const { rows, doc, selected } = state;
        return (
          <>
            <div className="cs-section-head">
              <h2>Layers</h2>
              <IconAction label="Collapse all" onClick={api.collapseAll} disabled={!rows.some((r) => r.open)}>
                <ChevronsDownUp size={14} />
              </IconAction>
            </div>
            <Rows rows={rows} doc={doc} selected={selected} />
          </>
        );
      },
    },
    "div",
  );
}

const rowHeight = 26;
const rowsPast = 12;

/**
 * The layer rows in view and a few past each edge, with spacers standing in for the rest, as
 * Paper does: a page of ten thousand layers drew ten thousand rows on every selection.
 */
function Rows({ rows, doc, selected }: { rows: ShownRow[]; doc: Document; selected: string[] }) {
  const list = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ start: 0, end: 60 });
  const measure = useCallback(() => {
    const el = list.current,
      scroller = el?.closest<HTMLElement>(".cs-scroll");
    if (!el || !scroller) return;
    const above = scroller.getBoundingClientRect().top - el.getBoundingClientRect().top;
    const first = Math.max(0, Math.floor(above / rowHeight));
    const start = Math.max(0, first - rowsPast),
      end = first + Math.ceil(scroller.clientHeight / rowHeight) + rowsPast;
    setRange((r) => (r.start === start && r.end === end ? r : { start, end }));
  }, []);
  useLayoutEffect(() => {
    const scroller = list.current?.closest<HTMLElement>(".cs-scroll");
    if (!scroller) return;
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(scroller);
    scroller.addEventListener("scroll", measure, { passive: true });
    return () => {
      resize.disconnect();
      scroller.removeEventListener("scroll", measure);
    };
  }, [measure]);
  // A layer picked on the board brings its row into view, so the list follows the selection.
  useEffect(() => {
    const el = list.current,
      scroller = el?.closest<HTMLElement>(".cs-scroll");
    const index = selected.length === 1 ? rows.findIndex((r) => r.key === selected[0]) : -1;
    if (!el || !scroller || index < 0) return;
    const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop + index * rowHeight;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (top + rowHeight > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = top + rowHeight - scroller.clientHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  const layers = byId(doc);
  const end = Math.min(rows.length, range.end);
  return (
    <div ref={list} className="cs-rows">
      {range.start > 0 && <div aria-hidden style={{ height: range.start * rowHeight, flexShrink: 0 }} />}
      {rows.slice(range.start, end).map((r) => {
        const layer = layers.get(r.key);
        return layer ? <Row key={r.key} layer={layer} row={r} /> : null;
      })}
      {end < rows.length && <div aria-hidden style={{ height: (rows.length - end) * rowHeight, flexShrink: 0 }} />}
    </div>
  );
}

function Row({ layer, row }: { layer: Layer; row: ShownRow }) {
  const { api } = useEditor();
  const Icon = layer.kind === "Frame" ? flowGlyph[flowOf(layer.style)] : glyph[layer.kind];
  return usePart(
    canvasEditor,
    "row",
    { value: layer.id },
    {
      className: "cs-row",
      style: { paddingLeft: 2 + row.depth * 14 },
      "aria-expanded": row.parent ? row.open : undefined,
      children: (
        <>
          {row.parent ? (
            // Out of the tab order: ← and → on the row do the same from the keyboard.
            <button type="button" className="cs-fold" data-fold tabIndex={-1} aria-label={row.open ? "Collapse" : "Expand"}
              onClick={(e) => api.fold(layer.id, !row.open, e.altKey)}>
              <ChevronRight size={12} aria-hidden />
            </button>
          ) : (
            <span className="cs-fold" aria-hidden />
          )}
          <Icon width={13} height={13} aria-hidden />
          <span>{layer.name}</span>
        </>
      ),
    },
    "div",
  );
}

/** Reads the board's rendered size after it commits, for layers whose CSS hugs or fills. */
function useRendered(api: Api, id: string, doc: Document) {
  const [size, setSize] = useState<{ w: number; h: number }>();
  useLayoutEffect(() => {
    const s = api.size(id);
    setSize(s && { w: s.w, h: s.h });
  }, [api, id, doc]);
  return size;
}

function Inspector({ doc, page, selected, editing, api, actions }: { doc: Document; page: string; selected: string[]; editing: string | null; api: Api; actions?: ReactNode }) {
  const tree = useMemo(() => pageLayers(doc.elements, page), [doc.elements, page]);
  if (!selected.length) {
    const current = doc.pages.find(p => p.id === page);
    return current && <PageAppearance page={current} doc={doc} change={api.write} />;
  }
  const layers = byId(doc);
  const many = selected.length > 1;
  const layer = layers.get(selected[0]);
  if (!layer) return null;
  return (
    <>
      <section className="cs-section cs-head">
        <div className="cs-section-head">
          <h2>{many ? `${selected.length} layers` : layer.group ? "Group" : (layer.shape?.kind ?? layer.kind)}</h2>
          <span className="cs-actions">{many ? <WrapActions api={api} /> : actions}</span>
        </div>
        {!many && (
          <input
            className="cs-input"
            aria-label="Name"
            value={layer.name}
            onChange={(e) => api.write((d) => update(d, layer.id, (l) => ({ ...l, name: e.target.value })), `${layer.id}:name`)}
          />
        )}
        {!many && layer.shape && (
          <Field label={countLabel(layer.shape.kind)}>
            <Num
              label={countLabel(layer.shape.kind)}
              value={layer.shape.count}
              min={3}
              max={1024}
              onCommit={(n) => api.write((d) => update(d, layer.id, (l) => changeShapeCount(l, Math.round(n))))}
            />
          </Field>
        )}
      </section>
      {!many && layer.path && editing === layer.id ? (
        <VectorPointSection layer={layer} api={api} />
      ) : (
        <>
          <PositionSection doc={doc} selected={selected} api={api} />
          {!many && <LayoutSection key={layer.id} doc={doc} layer={layer} api={api} />}
        </>
      )}
      {!many && layer.kind === "Text" && <TypographySection key={"type:" + layer.id} layer={layer} doc={doc} change={api.write} />}
      {many ? (
        <MultiLayerInspector key={selected.join()} doc={doc} tree={tree} layers={selected.flatMap((id) => layers.get(id) ?? [])}
          ids={new Set(selected)} change={api.write} />
      ) : (
        <InspectorAppearance key={"paint:" + layer.id} tree={tree} doc={doc} layer={layer} change={api.write} />
      )}
    </>
  );
}

function WrapActions({ api }: { api: Api }) {
  return (
    <>
      <IconAction label="Group selection" shortcut="⌘G" onClick={() => api.wrap("Group")}>
        <Group size={14} />
      </IconAction>
      <IconAction label="Frame selection" shortcut="⌥⌘G" onClick={() => api.wrap("Frame")}>
        <Frame size={14} />
      </IconAction>
    </>
  );
}

/** A small icon button for a section's heading, its shortcut in a tooltip. */
export function IconAction({ label, shortcut, onClick, disabled, children }: { label: string; shortcut?: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="cs-icon-action" aria-label={label} disabled={disabled} onClick={onClick}>
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent>
        {label}
        {shortcut && <Shortcut keys={shortcut} />}
      </TooltipContent>
    </Tooltip>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="cs-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="cs-field">
      <span className="cs-label">{label}</span>
      {children}
    </div>
  );
}

const alignX: { place: Place; label: string; Icon: LucideIcon }[] = [
  { place: "start", label: "Align left", Icon: AlignStartVertical },
  { place: "center", label: "Align horizontal centers", Icon: AlignCenterVertical },
  { place: "end", label: "Align right", Icon: AlignEndVertical },
];
const alignY: { place: Place; label: string; Icon: LucideIcon }[] = [
  { place: "start", label: "Align top", Icon: AlignStartHorizontal },
  { place: "center", label: "Align vertical centers", Icon: AlignCenterHorizontal },
  { place: "end", label: "Align bottom", Icon: AlignEndHorizontal },
];

function PositionSection({ doc, selected, api }: { doc: Document; selected: string[]; api: Api }) {
  const layers = byId(doc);
  const free = selected.filter((k) => !inFlow(doc, layers.get(k)!));
  const layer = layers.get(selected[0])!;
  // Figma aligns one layer inside its frame and several to each other; auto layout places its own.
  const why =
    selected.length === 1
      ? !layer.parent
        ? "Align works inside a frame"
        : free.length === 0
          ? "Auto layout places this layer"
          : undefined
      : free.length < 2
        ? "Auto layout places these layers"
        : undefined;
  const group = (axis: "x" | "y", items: typeof alignX) => (
    <ToolbarGroup className="cs-seg">
      {items.map(({ place, label, Icon }) => (
        <ToolbarButton key={place} className="cs-icon" aria-label={label} title={why ?? label} disabled={!!why} onClick={() => api.align(axis, place)}>
          <Icon size={15} />
        </ToolbarButton>
      ))}
    </ToolbarGroup>
  );
  const one = selected.length === 1;
  const flowChild = one && inFlow(doc, layer);
  return (
    <Section title="Position">
      <Field label="Alignment">
        <Toolbar className="cs-pair" aria-label="Alignment">
          {group("x", alignX)}
          {group("y", alignY)}
        </Toolbar>
      </Field>
      {one && (
        <>
          <Field label="Position">
            <div className="cs-pair">
              <Num label="X" value={layer.x} disabled={flowChild} onCommit={(x) => api.write((d) => update(d, layer.id, (l) => ({ ...l, x })))} />
              <Num label="Y" value={layer.y} disabled={flowChild} onCommit={(y) => api.write((d) => update(d, layer.id, (l) => ({ ...l, y })))} />
            </div>
          </Field>
          <Field label="Rotation">
            <div className="cs-pair">
              <Num label="∠" value={degrees(layer.style.rotate)} suffix="°" onCommit={(r) => api.setStyle(layer.id, { rotate: r + "deg" })} />
              <Toolbar className="cs-seg" aria-label="Rotate">
                <ToolbarButton className="cs-icon" aria-label="Rotate 90° right" onClick={() => api.rotate(layer.id, 90)}>
                  <RotateCw size={15} />
                </ToolbarButton>
              </Toolbar>
            </div>
          </Field>
        </>
      )}
    </Section>
  );
}

/** Figma's three mirroring glyphs: handles apart, in line, and in line at equal length. */
const mirrors: { mode: Mirror; label: string; glyph: ReactNode }[] = [
  { mode: "none", label: "No mirroring", glyph: <path d="M2 11 L7 9 L12 3" /> },
  { mode: "angle", label: "Mirror angle", glyph: <path d="M2 12 L14 5" /> },
  { mode: "length", label: "Mirror angle and length", glyph: <path d="M2 11 L14 5" /> },
];
const mirrorDot: Record<Mirror, [number, number]> = { none: [7, 9], angle: [5.4, 10], length: [8, 8] };
/** One value when every item agrees, NaN otherwise, which the number fields draw blank. */
const common = (values: number[]) => (values.length && values.every((v) => Math.abs(v - values[0]) < 1e-6) ? values[0] : NaN);

/**
 * The inspector while points are being edited: where the picked points sit in the layer's parent,
 * alignment between them, their mirroring and their corner radius. With nothing picked the radius
 * applies to every corner, as Figma's does.
 */
function VectorPointSection({ layer, api }: { layer: Layer; api: Api }) {
  const [state] = useVectorEdit();
  const net = useMemo(() => networkOf(layer.path!), [layer.path]);
  const ids = state.vertices.filter((i) => i < net.vertices.length);
  const { width: w, height: h } = layer.path!;
  const angle = degrees(layer.style.rotate);
  const toParent = (p: { x: number; y: number }) => {
    const q = turn(minus(p, { x: w / 2, y: h / 2 }), angle);
    return { x: layer.x + w / 2 + q.x, y: layer.y + h / 2 + q.y };
  };
  const toLocal = (p: { x: number; y: number }) => {
    const q = turn({ x: p.x - layer.x - w / 2, y: p.y - layer.y - h / 2 }, -angle);
    return { x: q.x + w / 2, y: q.y + h / 2 };
  };
  const write = (change: (n: Network) => void, group?: string) => {
    const next = structuredClone(net);
    change(next);
    api.write((d) => update(d, layer.id, (l) => networkLayer(l, next)), group);
  };
  const placed = ids.map((i) => toParent(net.vertices[i]));
  const moveTo = (axis: "x" | "y", value: (i: number) => number) =>
    write((n) =>
      ids.forEach((i, k) => {
        const target = toLocal({ ...placed[k], [axis]: value(k) });
        translateVertices(n, new Set([i]), minus(target, n.vertices[i]));
      }),
    );
  const align = (axis: "x" | "y", place: Place) => {
    const values = placed.map((p) => p[axis]);
    const lo = Math.min(...values),
      hi = Math.max(...values);
    moveTo(axis, () => (place === "start" ? lo : place === "end" ? hi : (lo + hi) / 2));
  };
  const corners = ids.length ? ids : net.vertices.map((_, i) => i);
  const mirrorable = ids.filter((i) => net.segments.filter((g) => g.a === i || g.b === i).length === 2);
  const mirror = mirrorable.length && mirrorable.every((i) => mirrorOf(net, i) === mirrorOf(net, mirrorable[0])) ? mirrorOf(net, mirrorable[0]) : null;
  const group = (axis: "x" | "y", items: typeof alignX) => (
    <ToolbarGroup className="cs-seg">
      {items.map(({ place, label, Icon }) => (
        <ToolbarButton key={place} className="cs-icon" aria-label={label} disabled={ids.length < 2} onClick={() => align(axis, place)}>
          <Icon size={15} />
        </ToolbarButton>
      ))}
    </ToolbarGroup>
  );
  return (
    <Section title="Points">
      <Field label="Alignment">
        <Toolbar className="cs-pair" aria-label="Point alignment">
          {group("x", alignX)}
          {group("y", alignY)}
        </Toolbar>
      </Field>
      <Field label="Position">
        <div className="cs-pair">
          <Num label="X" value={common(placed.map((p) => p.x))} disabled={!ids.length} onCommit={(x) => moveTo("x", () => x)} />
          <Num label="Y" value={common(placed.map((p) => p.y))} disabled={!ids.length} onCommit={(y) => moveTo("y", () => y)} />
        </div>
      </Field>
      <Field label="Mirroring">
        <ToggleGroup
          className="cs-seg cs-mirroring"
          aria-label="Mirroring"
          value={mirror ? [mirror] : []}
          onValueChange={(v) => v[0] && write((n) => mirrorable.forEach((i) => setMirror(n, i, v[0] as Mirror)))}
        >
          {mirrors.map(({ mode, label, glyph }) => (
            <Tooltip key={mode}>
              <TooltipTrigger asChild>
                <Toggle value={mode} className="cs-icon" aria-label={label} disabled={!mirrorable.length}>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round">
                    {glyph}
                    <circle cx={mirrorDot[mode][0]} cy={mirrorDot[mode][1]} r="1.6" fill="currentColor" stroke="none" />
                  </svg>
                </Toggle>
              </TooltipTrigger>
              <TooltipContent>{label}</TooltipContent>
            </Tooltip>
          ))}
        </ToggleGroup>
      </Field>
      <Field label="Corner radius">
        <Num
          label="◜"
          value={common(corners.map((i) => net.vertices[i].radius ?? 0))}
          min={0}
          onCommit={(r) =>
            write((n) =>
              corners.forEach((i) => {
                if (r > 0) n.vertices[i].radius = r;
                else delete n.vertices[i].radius;
              }),
            )
          }
        />
      </Field>
    </Section>
  );
}

const flows = [
  { flow: "free", label: "Freeform", Icon: flowGlyph.free },
  { flow: "vertical", label: "Vertical", Icon: flowGlyph.vertical },
  { flow: "horizontal", label: "Horizontal", Icon: flowGlyph.horizontal },
  { flow: "grid", label: "Grid", Icon: flowGlyph.grid },
] satisfies { flow: Flow; label: string; Icon: unknown }[];
const places: Place[] = ["start", "center", "end"];

function LayoutSection({ doc, layer, api }: { doc: Document; layer: Layer; api: Api }) {
  const rendered = useRendered(api, layer.id, doc);
  const flow = flowOf(layer.style);
  const frame = layer.kind === "Frame";
  const parent = layer.parent ? byId(doc).get(layer.parent) : undefined;
  const parentFlow = parent ? flowOf(parent.style) : undefined;
  const auto = frame && flow !== "free";
  const can = (mode: Sizing) => mode === "fixed" || (mode === "hug" ? auto || layer.kind === "Text" : parentFlow === "grid");
  const sizing = (axis: Axis) => (
    <Size
      axis={axis}
      value={axis === "width" ? rendered?.w : rendered?.h}
      mode={sizingOf(layer, axis, parentFlow)}
      modes={(["fixed", "hug", "fill"] as Sizing[]).filter(can)}
      onValue={(v) => api.setStyle(layer.id, { [axis]: v + "px" })}
      onMode={(m) => api.setSizing(layer.id, axis, m)}
    />
  );
  const pad = padValue(layer.style, flow);
  const [top, right, , left] = sides(layer.style.padding, doc.tokens).map(pixels);
  return (
    <Section title={auto ? "Auto layout" : "Layout"}>
      {frame && (
        <Field label="Flow">
          <ToggleGroup className="cs-seg cs-flow" value={[flow]} onValueChange={(v) => v[0] && api.setFlow(layer.id, v[0] as Flow)} aria-label="Flow">
            {flows.map(({ flow: f, label, Icon }) => (
              <Toggle key={f} value={f} className="cs-icon" aria-label={label} title={label}>
                <Icon width={15} height={15} />
              </Toggle>
            ))}
          </ToggleGroup>
        </Field>
      )}
      <Field label="Resizing">
        <div className="cs-pair">
          {sizing("width")}
          {sizing("height")}
        </div>
      </Field>
      {auto && (
        <>
          <div className="cs-pair cs-top">
            <Field label="Alignment">
              <ToggleGroup
                className="cs-pad"
                data-flow={flow}
                aria-label="Align children"
                value={pad.x && pad.y ? [`${pad.x} ${pad.y}`] : []}
                onValueChange={(v) => {
                  const [x, y] = (v[0] ?? "").split(" ") as Place[];
                  if (x && y) api.setPad(layer.id, x, y);
                }}
              >
                {places.flatMap((y) =>
                  places.map((x) => <Toggle key={`${x} ${y}`} value={`${x} ${y}`} className="cs-cell" aria-label={`${y} ${x}`} />),
                )}
              </ToggleGroup>
            </Field>
            <div className="cs-stack">
              <Field label="Gap">
                <Num label="↔" value={pixels(layer.style.gap) || 0} min={0} onCommit={(g) => api.setStyle(layer.id, { gap: g + "px" }, `${layer.id}:gap`)} />
              </Field>
              {flow === "grid" && (
                <Field label="Columns">
                  <Num label="#" value={gridColumns(layer.style) ?? 3} min={1} max={64} onCommit={(n) => api.setStyle(layer.id, { gridTemplateColumns: columnsValue(n) })} />
                </Field>
              )}
            </div>
          </div>
          <Field label="Padding">
            <div className="cs-pair">
              <Num label="H" value={left === right ? left : 0} min={0} onCommit={(h) => api.setStyle(layer.id, { padding: `${top}px ${h}px` })} />
              <Num label="V" value={top} min={0} onCommit={(v) => api.setStyle(layer.id, { padding: `${v}px ${left}px` })} />
            </div>
          </Field>
        </>
      )}
      {frame && (
        <label className="cs-check">
          <Checkbox
            className="cs-box"
            checked={layer.style.overflow === "hidden"}
            onCheckedChange={(c) => api.setStyle(layer.id, { overflow: c ? "hidden" : "visible" })}
          >
            <CheckboxIndicator className="cs-box-mark">
              <Check size={11} />
            </CheckboxIndicator>
          </Checkbox>
          Clip content
        </label>
      )}
    </Section>
  );
}

const modeLabel: Record<Sizing, string> = { fixed: "Fixed", hug: "Hug", fill: "Fill" };

function Size({
  axis,
  value,
  mode,
  modes,
  onValue,
  onMode,
}: {
  axis: Axis;
  value?: number;
  mode: Sizing;
  modes: Sizing[];
  onValue: (v: number) => void;
  onMode: (m: Sizing) => void;
}) {
  return (
    <div className="cs-size">
      <Num label={axis === "width" ? "W" : "H"} value={value ?? NaN} min={1} onCommit={onValue} />
      <Select value={mode} onValueChange={(m) => m && onMode(m as Sizing)}>
        <SelectTrigger className="cs-mode" aria-label={`${axis} sizing`} disabled={modes.length < 2}>
          <SelectValue>{modeLabel[mode]}</SelectValue>
        </SelectTrigger>
        <SelectContent className="cs-menu" side="bottom" align="end">
          <SelectList>
            {modes.map((m) => (
              <SelectItem key={m} value={m} className="cs-menu-item">
                {modeLabel[m]}
              </SelectItem>
            ))}
          </SelectList>
        </SelectContent>
      </Select>
    </div>
  );
}

function Num({
  label,
  value,
  min,
  max,
  suffix,
  disabled,
  onCommit,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  suffix?: string;
  disabled?: boolean;
  onCommit: (v: number) => void;
}) {
  const shown = Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
  return (
    <NumberInput className="cs-num" value={shown} min={min} max={max} disabled={disabled} onValueCommit={(v) => v !== null && v !== shown && onCommit(v)}>
      <NumberInputScrubArea className="cs-num-label">{label}</NumberInputScrubArea>
      <NumberInputControl className="cs-num-input" aria-label={label} />
      {suffix && <span className="cs-num-suffix">{suffix}</span>}
    </NumberInput>
  );
}
