import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { fileSrc, invoke, LOCAL, serverOfPath } from "@/lib/transport";
import type { FileBody } from "@/types/events";
import type { CanvasSession } from "./useCanvasDocument";
import type { CanvasCamera } from "./canvasCamera";
import type { Layer, Document } from "./document";
import { importSvg } from "./svgImport.js";
import { canvasBoardMetrics, measureExport } from "./measureExport";
import { prepareCanvasSave } from "./canvasSave";
import { exportSvg } from "./svgExport.js";
import { checkMediaBytes, fitMedia, importMedia, mediaExtensions, mediaType } from "./mediaImport";

type DropPoint = { x: number; y: number; board: Element };

const isNative = () => "__TAURI_INTERNALS__" in window && !document.documentElement.hasAttribute("data-demo");
async function readMedia(path: string) {
  const name = path.split(/[\\/]/).at(-1)!;
  const body = await invoke<FileBody>("read_file", { path }, LOCAL);
  if (body.kind === "text") return new File([body.text], name);
  const response = await fetch(body.kind === "video" ? fileSrc(body.path) : body.dataUrl);
  if (!response.ok) throw Error("Could not read " + name + ".");
  checkMediaBytes(Number(response.headers.get("content-length")));
  return new File([await response.blob()], name);
}
/** Files in and layers out of an open canvas: paste, drop and pick to import, copy as SVG, export. */
export function useCanvasTransfer({
  root,
  session,
  doc,
  page,
  selected,
  camera,
  tool,
  select,
  surface,
}: {
  root: RefObject<HTMLElement | null>;
  session: CanvasSession;
  doc: Document | null | undefined;
  page: string | undefined;
  selected: Layer | undefined;
  camera: Pick<CanvasCamera, "latest">;
  tool: string;
  select: (id: string) => void;
  // Which elements are the board and the layers list, since each editor draws its own. A locked
  // surface takes nothing in, so an agent's preview never gets a layer written under it.
  surface: { board: string; layers: string; locked?: boolean };
}) {
  const [notice, setNotice] = useState("");
  const [exporting, setExporting] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const context = useMemo(() => ({ session, page, selectedId: selected?.id, tool }), [session, page, selected?.id, tool]);
  const active = useRef<typeof context | null>(null);
  useLayoutEffect(() => {
    active.current = context;
    return () => { active.current = null; };
  }, [context]);
  const fail = (e: unknown) => setNotice(String(e));
  async function insert(sources: (string | File)[], point?: DropPoint) {
    const board = (point?.board ?? root.current?.querySelector(surface.board))?.getBoundingClientRect();
    if (!page || !board || !sources.length || surface.locked) return;
    const view = camera.latest(),
      parent = !point && selected?.kind === "Frame" ? selected : undefined;
    const parentElement =
      parent && root.current?.querySelector<HTMLElement>(`[data-layer="${CSS.escape(parent.id)}"]`);
    checkMediaBytes(sources.reduce((total, source) => total +
      (typeof source === "string" || mediaType(source.name, source.type) === "image/svg+xml" ? 0 : source.size), 0));
    const batch = await Promise.all(sources.map(source => typeof source === "string"
      ? importSvg(source, { page, parent: parent?.id })
      : importMedia(source, page, parent?.id ?? null)));
    batch.forEach((data, i) => {
      const frame = data.layers[0];
      const availableW = parent ? parentElement?.clientWidth || parseFloat(parent.style.width) : board.width / view.zoom;
      const availableH = parent ? parentElement?.clientHeight || parseFloat(parent.style.height) : board.height / view.zoom;
      fitMedia(frame, availableW, availableH);
      for (const [axis, size, start] of [
        ["x", "width", "left"],
        ["y", "height", "top"],
      ] as const) {
        frame[axis] = point
          ? (point[axis] - board[start] - view[axis]) / view.zoom
          : (parent
              ? (parseFloat(parentElement ? getComputedStyle(parentElement)[size] : parent.style[size]) ||
                  0) / 2
              : (board[size] / 2 - view[axis]) / view.zoom) -
            parseFloat(frame.style[size]) / 2;
        frame[axis] += i * 16;
      }
    });
    await session.importLayers(page, parent?.id ?? null, batch.flatMap(b => b.layers));
    if (active.current !== context) return;
    select(batch[batch.length - 1].root);
    const names: Record<string, string> = {
      "clip-path": "clipping paths",
      clipPath: "clipping paths",
      text: "text",
      image: "images",
    };
    const dropped = [...new Set(batch.flatMap((b) => b.dropped.map((k) => names[k] ?? k)))];
    const count = batch.reduce((n, b) => n + b.layers.length - 1, 0);
    setNotice(
      dropped.length
        ? `Imported ${count} ${count === 1 ? "shape" : "shapes"}. Skipped ${dropped.join(", ")}.`
        : "",
    );
  }
  async function pick() {
    if (surface.locked) return;
    if (!isNative()) {
      input.current?.click();
      return;
    }
    const paths = await open({
      multiple: true,
      filters: [{ name: "Images, videos and SVGs", extensions: mediaExtensions }],
    });
    if (paths) await insert(await Promise.all(paths.map(readMedia)));
  }
  function svgMarkup() {
    if (!doc || !selected) throw Error("Select a layer to export.");
    const board = root.current?.querySelector<HTMLElement>(surface.board);
    return exportSvg(doc, selected.id, board ? measureExport(doc, selected, board) : undefined);
  }
  async function copy() {
    await navigator.clipboard.writeText(svgMarkup());
    setNotice("Copied as SVG.");
  }
  async function save(format: "png" | "svg" | "pdf") {
    if (!doc || !selected || exporting) return;
    setExporting(true);
    setNotice("");
    try {
      let blob: Blob;
      if (format === "svg") {
        const markup = svgMarkup();
        if (isNative()) {
          await invoke("save_svg_file", { title: selected.name, markup }, LOCAL);
          return;
        }
        blob = new Blob([markup], { type: "image/svg+xml" });
      } else {
        const board = root.current?.querySelector<HTMLElement>(surface.board);
        if (!board) throw Error("Open the canvas to export a layer.");
        const { viewportSize: viewport, boardSize, boardFont } = canvasBoardMetrics(board);
        const payload = await prepareCanvasSave("", JSON.stringify(doc));
        const data = await invoke<string>("render_canvas_selection", {
          content: payload.content, gzip: !!payload.gzip, layer: selected.id, format,
          viewport, boardSize, boardFont,
        }, serverOfPath(session.file.project));
        if (isNative()) {
          await invoke("save_canvas_binary", { title: selected.name, format, data }, LOCAL);
          return;
        }
        const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
        blob = new Blob([bytes], { type: format === "png" ? "image/png" : "application/pdf" });
      }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = selected.name + "." + format;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    } finally {
      setExporting(false);
    }
  }
  const latest = useRef(insert);
  latest.current = insert;
  useEffect(() => {
    if (!isNative()) return;
    const subscription = getCurrentWebview().onDragDropEvent(async ({ payload }) => {
      if (payload.type !== "drop") return;
      const x = payload.position.x / devicePixelRatio,
        y = payload.position.y / devicePixelRatio;
      const board = document.elementFromPoint(x, y)?.closest(surface.board);
      if (!board || !root.current?.contains(board)) return;
      try {
        await latest.current(await Promise.all(payload.paths.filter(p => mediaType(p)).map(readMedia)), {
          board, x, y,
        });
      } catch (e) {
        fail(e);
      }
    });
    return () => {
      void subscription.then((off) => off());
    };
  }, [root, surface.board]);
  return {
    notice,
    input,
    files: (list: File[]) => void insert(list).catch(fail),
    pick: () => void pick().catch(fail),
    copy: () => void copy().catch(fail),
    exporting,
    save: (format: "png" | "svg" | "pdf") => void save(format).catch(fail),
    events: {
      onPaste: (e: React.ClipboardEvent) => {
        const target = e.target;
        if (
          !(target instanceof Element) ||
          (target instanceof HTMLElement && target.isContentEditable) ||
          target.closest("input,textarea,.ce-composer") ||
          !(target === root.current || target.closest(surface.board + "," + surface.layers))
        )
          return;
        const data = e.clipboardData,
          media = Array.from(data.files).filter(f => mediaType(f.name, f.type));
        if (media.length) {
          e.preventDefault();
          void insert(media).catch(fail);
          return;
        }
        const source =
          data.getData("image/svg+xml") ||
          ["text/plain", "text/html"]
            .map((type) => data.getData(type))
            .find((s) => /^\s*(?:<\?xml[\s\S]*?\?>\s*)?<svg(?:\s|\/?>)/i.test(s));
        if (source) {
          e.preventDefault();
          void insert([source]).catch(fail);
        }
      },
      onDragOver: (e: React.DragEvent) => {
        if ((e.target as HTMLElement).closest(surface.board) && e.dataTransfer.types.includes("Files"))
          e.preventDefault();
      },
      onDrop: (e: React.DragEvent) => {
        const board = (e.target as Element).closest(surface.board);
        if (!board || !e.dataTransfer.files.length) return;
        e.preventDefault();
        void insert(Array.from(e.dataTransfer.files), {
          board, x: e.clientX,
          y: e.clientY,
        }).catch(fail);
      },
    },
  };
}
