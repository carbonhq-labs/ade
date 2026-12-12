import type { MutableRefObject, RefObject } from "react";
import { useCanvasWindowPart } from "@/lib/canvasWindow";
import { canvasBoardMetrics } from "../measureExport";
import type { CanvasSession } from "../useCanvasDocument";
import type { CanvasSdkApi } from "./parts";
import type { Tool } from "./primitive";

/** The tools by the names `carbon canvas view tool` and `view state` use. */
const toolNames: Record<Tool, string> = {
  select: "Select", hand: "Hand", Ask: "Ask", Frame: "Frame", Rectangle: "Rectangle", Text: "Text",
  Pen: "Pen", Pencil: "Pencil", Line: "Line", Arrow: "Arrow", Ellipse: "Ellipse", Polygon: "Polygon", Star: "Star",
};

/** A command for a feature this editor does not have yet: said plainly, so an agent stops trying. */
const later = (what: string) => Error(what + " is not in the new canvas editor yet.");

/**
 * Answers `carbon canvas view …` for the open canvas: what the editor shows, and the commands
 * that move it. The shapes predate this editor, and the CLI and agents already read them.
 */
export function useViewCommands({ api, root, focusedField, session, mode, setMode, hasNavigation }: {
  api: MutableRefObject<CanvasSdkApi | null>;
  root: RefObject<HTMLElement | null>;
  focusedField: RefObject<Element | null>;
  session: CanvasSession;
  mode: "Design" | "Theme";
  setMode: (mode: "Design" | "Theme") => void;
  hasNavigation: boolean;
}) {
  useCanvasWindowPart("editor", async ({ command }) => {
    if (command.group !== "view") throw Error("Choose a view command.");
    const a = command.args;
    const { doc, preview, saving, conflict, error } = session.get();
    const editor = doc ? api.current : null;
    if (a.op === "state") {
      const shown = editor?.view();
      return {
        ...canvasBoardMetrics(root.current?.querySelector(".cs-board")),
        page: shown?.page,
        layer: shown?.selected.length === 1 ? shown.selected[0] : null,
        layers: shown?.selected ?? [],
        tool: toolNames[shown?.tool ?? "select"],
        mode,
        renderer: "DOM",
        view: shown?.viewport ?? { x: 0, y: 0, zoom: 1 },
        pagesOpen: true,
        folded: [],
        saving,
        conflict,
        error,
        ready: !!doc,
      };
    }
    if (a.op === "selection") {
      const shown = editor?.view();
      if (!shown) throw Error(error || "Canvas is loading.");
      const byId = new Map(shown.doc.elements.map((l) => [l.id, l]));
      return {
        page: shown.page,
        layers: shown.selected.flatMap((id) => {
          const l = byId.get(id);
          return l ? [{ id: l.id, name: l.name, kind: l.kind, parent: l.parent }] : [];
        }),
      };
    }
    if (!editor && a.op !== "reload") throw Error(error || "Canvas is loading.");
    if (preview && (a.op === "undo" || a.op === "redo" || a.op === "keep-mine"))
      throw Error("The canvas is locked while an agent is editing.");
    // A field still holding a typed value commits it on blur, before the command reads the document.
    const blurField = () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && (root.current?.contains(focused) || focused === focusedField.current)) focused.blur();
    };
    if (a.op === "save" || a.op === "undo" || a.op === "redo" || a.op === "keep-mine") blurField();
    const shown = editor?.view();
    switch (a.op) {
      case "page":
        if (!shown!.doc.pages.some((p) => p.id === a.id)) throw Error("Unknown page.");
        editor!.setPage(a.id);
        break;
      case "select":
        if (a.id !== null && !shown!.doc.elements.some((l) => l.id === a.id && l.page === shown!.page)) throw Error("Unknown layer on this page.");
        editor!.select(a.id === null ? [] : [a.id]);
        break;
      case "mode":
        if (a.mode !== "Design" && a.mode !== "Theme") throw Error("Choose Design or Theme.");
        if (a.mode === "Theme" && !hasNavigation) throw Error("Open the Canvas workspace sidebar to use Theme.");
        setMode(a.mode);
        break;
      case "renderer":
        if (a.renderer !== "DOM") throw later("The " + a.renderer + " renderer");
        break;
      case "tool": {
        const match = (Object.keys(toolNames) as Tool[]).find((t) => toolNames[t] === (a.tool === "Comment" ? "Ask" : a.tool));
        if (!match) throw later("The " + a.tool + " tool");
        if (preview && match !== "select" && match !== "hand") throw Error("The canvas is locked while an agent is editing.");
        editor!.setTool(match);
        if (match === "Ask" && editor!.view().tool !== match) throw Error("Open a canvas conversation first.");
        break;
      }
      case "pan":
        editor!.viewport.setViewport({ ...editor!.viewport.get(), x: a.x, y: a.y });
        break;
      case "zoom":
        if (a.factor < 0.05 || a.factor > 8) throw Error("Choose a zoom between 0.05 and 8.");
        editor!.viewport.zoomTo(a.factor);
        break;
      case "fit":
        editor!.fit();
        break;
      case "tree":
        throw later("Folding a layer");
      case "panel":
        if (a.panel !== "pages") throw Error("Unknown panel.");
        throw later("Hiding the pages list");
      case "undo":
      case "redo":
        if (!session.travel(a.op === "redo")) throw Error("No editor history in that direction.");
        await session.flush();
        break;
      case "reload":
        await session.reload(blurField);
        break;
      case "save":
        await session.flush();
        break;
      case "keep-mine":
        await session.keepMine();
        break;
      default:
        throw Error("Unknown editor action.");
    }
    if (["undo", "redo", "save", "reload", "keep-mine"].includes(a.op) && session.get().error) throw Error(session.get().error);
  });
}
