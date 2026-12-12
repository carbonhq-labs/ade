import { useCanvasWindowPart } from "@/lib/canvasWindow";
import { useContext, useLayoutEffect, useRef, type RefObject } from "react";
import mountAsk, { type AskHit, type AskItem } from "@/lib/askOverlay.js";
import { addCanvasAnnotations } from "@/hooks/useAnnotations";
import { CanvasCommentTarget } from "@/lib/canvasChat";
import { canvasPath, type CanvasFile } from "@/lib/canvasFile";
import { displayPath, invoke, LOCAL } from "@/lib/transport";
import type { Attachment } from "@/types/events";
import type { Snapshot } from "./CanvasMarkup";
import type { CanvasCamera } from "./canvasCamera";
import type { Page } from "./document";

type Batch = {
  items: Map<number, AskItem>;
  crops: Map<number, Promise<string | null>>;
  bar: { x: number; y: number } | null;
};

// An open canvas tab outlives its editor when the reader switches tabs.
const openBatches = new WeakMap<CanvasFile, Map<string, Batch>>();

function batchFor(file: CanvasFile, destination: string) {
  const batches = openBatches.get(file) ?? new Map<string, Batch>();
  openBatches.set(file, batches);
  const batch: Batch = batches.get(destination) ?? { items: new Map(), crops: new Map(), bar: null };
  batches.set(destination, batch);
  return batch;
}

export function CanvasAsk({ board, primary, active, locked = false, setTool, file, page, camera, capture, hit }: {
  board: RefObject<HTMLDivElement | null>;
  active: boolean;
  locked?: boolean;
  primary: boolean;
  setTool: (tool: "Select") => void;
  file: CanvasFile;
  page: Page;
  camera: Pick<CanvasCamera, "get" | "subscribe">;
  capture: Snapshot;
  hit: (x: number, y: number) => AskHit | null;
}) {
  const target = useContext(CanvasCommentTarget);
  const destination = target?.draftKey;
  const latest = useRef({ hit, capture, page, reveal: target?.reveal });
  useLayoutEffect(() => { latest.current = { hit, capture, page, reveal: target?.reveal }; });
  const path = displayPath(canvasPath(file));
  useCanvasWindowPart("ask", async ({ command }) => {
    if (command.group !== "view" || command.args.op !== "annotate") throw Error("Choose an Ask annotation.");
    if (locked) throw Error("The canvas is locked while an agent is editing.");
    const root = board.current;
    if (!root || !destination) throw Error("Open a canvas conversation first.");
    const { note, x, y, width, height } = command.args;
    if (!note.trim()) throw Error("Enter an annotation.");
    const element = x != null && y != null && width == null ? hit(x, y) : null;
    if (x != null && width == null && !element) throw Error("Choose a visible layer or supply an area.");
    const rect = element?.rect ?? { x: x ?? 0, y: y ?? 0, width: width ?? root.clientWidth, height: height ?? root.clientHeight };
    const left = Math.max(0, rect.x), top = Math.max(0, rect.y);
    const crop = { x: left, y: top, width: Math.min(root.clientWidth, rect.x + rect.width) - left,
      height: Math.min(root.clientHeight, rect.y + rect.height) - top };
    if (crop.width <= 0 || crop.height <= 0) throw Error("Choose an area on the visible board.");
    const view = camera.get();
    const captured = await addCanvasAnnotations(destination, [{ note, url: path + "#" + page.id, title: file.name + " / " + page.name,
      target: element?.target ?? { kind: x == null ? "page" : "region" },
      rect: { x: (rect.x - view.x) / view.zoom, y: (rect.y - view.y) / view.zoom, width: rect.width / view.zoom, height: rect.height / view.zoom },
      crop: capture(root, view, page, crop).then(png => invoke<Attachment>("canvas_snapshot", { png }, LOCAL)),
    }]);
    target?.reveal?.();
    if (!captured) throw Error("The note was added, but its screenshot could not be saved.");
  }, primary);
  useLayoutEffect(() => {
    const root = board.current;
    if (!root || !active || !destination) return;
    const state = batchFor(file, destination);
    let leaving = false;
    const track = root.closest(".ce-stage")?.querySelector<HTMLElement>(".ce-palette-track");
    const api = mountAsk({
      toolbarBounds: track ? () => {
        const rect = track.getBoundingClientRect();
        const top = root.getBoundingClientRect().top;
        return { top: rect.top - top, bottom: rect.bottom - top };
      } : undefined,
      board: root,
      title: file.name + " / " + page.name,
      url: path + "#" + page.id,
      init: { items: [...state.items.values()], bar: state.bar },
      hit: (x, y) => latest.current.hit(x, y),
      toWorld: ({ x, y, width, height }) => {
        const v = camera.get();
        return { x: (x - v.x) / v.zoom, y: (y - v.y) / v.zoom,
          width: width === undefined ? undefined : width / v.zoom, height: height === undefined ? undefined : height / v.zoom };
      },
      toView: ({ x, y, width, height }) => {
        const v = camera.get();
        return { x: v.x + x * v.zoom, y: v.y + y * v.zoom,
          width: width === undefined ? undefined : width * v.zoom, height: height === undefined ? undefined : height * v.zoom };
      },
      onMessage: (msg) => {
        switch (msg.type) {
          case "shot": {
            const { rect } = msg;
            const x = Math.max(0, rect.x), y = Math.max(0, rect.y);
            const width = Math.min(root.clientWidth, rect.x + rect.width) - x;
            const height = Math.min(root.clientHeight, rect.y + rect.height) - y;
            const crop = latest.current.capture(root, camera.get(), latest.current.page, { x, y, width, height })
              .catch(() => null);
            state.crops.set(msg.id, crop);
            break;
          }
          case "save": state.items.set(msg.item.id, msg.item); break;
          case "remove": state.items.delete(msg.id); state.crops.delete(msg.id); break;
          case "clear": state.items.clear(); state.crops.clear(); break;
          case "bar": state.bar = msg.at; break;
          case "send": {
            const marked = [...state.items.values()].map(({ id, note, url, title, target, area }) => ({
              note, url, title, target, rect: area,
              crop: Promise.resolve(state.crops.get(id)).then(png =>
                png ? invoke<Attachment>("canvas_snapshot", { png }, LOCAL) : null),
            }));
            void addCanvasAnnotations(destination, marked);
            latest.current.reveal?.();
            state.items.clear();
            state.crops.clear();
            setTool("Select");
            break;
          }
          case "close": if (!leaving) setTool("Select"); break;
        }
      },
    });
    const unsubscribe = camera.subscribe(api.render);
    // In Compare, Ask wraps within one board while the drawing palette spans both.
    const fitToolbar = () => {
      if (track) track.style.minHeight = api.toolbar.offsetHeight + "px";
      api.render();
    };
    fitToolbar();
    const resize = new ResizeObserver(fitToolbar);
    resize.observe(api.toolbar);
    resize.observe(root);
    if (track) resize.observe(track);
    root.focus({ preventScroll: true });
    return () => {
      leaving = true;
      resize.disconnect();
      track?.style.removeProperty("min-height");
      unsubscribe();
      api.close();
      for (const id of state.crops.keys()) if (!state.items.has(id)) state.crops.delete(id);
    };
  }, [active, board, destination, camera, path, file, page.id, page.name, setTool]);
  return null;
}
