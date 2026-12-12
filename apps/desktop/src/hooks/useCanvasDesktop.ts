import { flushSync } from "react-dom";
import { flushCanvasDocument, openCanvasDocument } from "@/components/canvases/useCanvasDocument";
import { canvasKey, type CanvasFile, type useCanvasLibrary } from "./useCanvasLibrary";
import { canvasWindowPart, useCanvasWindow, visibility, waitForCanvasEditor, type WindowRequest } from "@/lib/canvasWindow";
import { isCanvasChat, type CanvasChatDock } from "@/lib/canvasChat";
import { invoke } from "@/lib/transport";
import { GENERATION_DISCLOSURE, submitCanvasGeneration } from "@/lib/canvasGeneration";
import type { Harness, SessionIndexItem } from "@/types/events";

type Desktop = {
  harness: Harness;
  library: ReturnType<typeof useCanvasLibrary>;
  visible: boolean;
  sessionCanvas: CanvasFile | null;
  visibleSession: string | null;
  dock: CanvasChatDock | null;
  controls: boolean;
  sidebar: boolean;
  setSidebar: (show: boolean) => void;
  setControls: (show: boolean) => void;
  design: (project: string) => void;
  /** Shows a canvas in a conversation's Design tab; false when that conversation is not here. */
  openBeside: (sessionId: string, file: CanvasFile) => boolean;
  navigate: (forward: boolean) => void;
  send: (text: string) => Promise<string>;
};

export function useCanvasDesktop(ui: Desktop) {
  async function runWindowCommand(req: WindowRequest, markUsed: (file: CanvasFile) => void) {
    const { command, project, folder, canvas } = req;
    if (command.group === "flush") return;
    const { library, dock } = ui;
    const embedded = !ui.visible && !!ui.sessionCanvas;
    const active = embedded ? ui.sessionCanvas : library.active;
    const boardVisible = ui.visible || embedded;
    if (command.group === "view") {
      switch (command.args.op) {
        case "state":
          return {
            visible: boardVisible,
            tabs: embedded ? [active] : library.tabs,
            active: active ?? null,
            inspector: !!active && ui.visible && ui.controls,
            sidebar: ui.sidebar,
            chat: ui.visible && !!dock?.open && !dock.minimized,
            library: ui.visible ? canvasWindowPart("library", req) : null,
            editor: boardVisible && active ? await canvasWindowPart("editor", req, embedded) : null,
          };
        case "all-projects":
          ui.design("");
          library.setLocation({ project: "", folder: "", archived: false });
          library.select(null);
          return;
        case "refresh":
          library.refresh();
          return;
        case "width":
          if (!ui.visible) throw Error("Open the Canvas workspace first.");
          if (command.args.panel === "sidebar") return canvasWindowPart("library", req);
          break;
        case "panel":
          if (command.args.panel !== "sidebar") break;
          if (!ui.visible) throw Error("Open the Canvas workspace first.");
          ui.setSidebar(visibility(command.args.visibility));
          return;
        case "back":
        case "forward":
          ui.navigate(command.args.op === "forward");
          return;
        case "open":
        case "library": {
          const action = command.args;
          const inventory = await invoke<{
            folders: string[];
            canvases: { name: string; folder: string; archived: boolean }[];
          }>("canvas_library", { projectPath: project });
          if (
            action.op === "open" &&
            !inventory.canvases.some((f) => !f.archived && f.name === canvas && f.folder === folder)
          )
            throw Error("Canvas unavailable. Check --canvas and --folder.");
          if (action.op === "library" && folder && !inventory.folders.includes(folder))
            throw Error("Unknown folder.");
          const file = canvas ? { project, folder, name: canvas } : null;
          const owner = req.session_id;
          if (action.op === "open" && file && owner && !isCanvasChat(owner) &&
              flushSync(() => ui.openBeside(owner, file))) {
            if (owner === ui.visibleSession) await waitForCanvasEditor(canvasKey(file), true);
            markUsed(file);
            return;
          }
          flushSync(() => {
            ui.design(project);
            library.setLocation({ project, folder, archived: action.op === "library" && action.archived });
            if (action.op === "open" && canvas) library.open({ project, folder, name: canvas });
            else library.select(null);
          });
          if (action.op === "open" && file) {
            await waitForCanvasEditor(canvasKey(file));
            markUsed(file);
          }
          return;
        }
        case "close": {
          const file = canvas ? { project, folder, name: canvas } : library.active;
          if (!file || file.project !== project || !library.tabs.some((t) => canvasKey(t) === canvasKey(file)))
            throw Error("Canvas tab is not open.");
          library.close(canvasKey(file));
          markUsed(file);
          return;
        }
        case "search":
        case "layout":
          if (!ui.visible) throw Error("Open the Canvas library first.");
          return canvasWindowPart("library", req);
      }
    }
    if (
      !boardVisible ||
      !active ||
      active.project !== project ||
      (canvas && (active.name !== canvas || active.folder !== folder))
    ) {
      throw Error("Open the target canvas in the desktop window first.");
    }
    if (embedded && command.group !== "comment" && (command.group !== "view" || command.args.op === "width" ||
        (command.args.op === "panel" && command.args.panel !== "pages")))
      throw Error("Open the Canvas workspace to use this command.");
    if (command.group !== "chat") markUsed(active);
    if (command.group === "view" && command.args.op === "width") {
      if (command.args.panel === "chat" && dock?.open && !dock.minimized) return canvasWindowPart("chat", req);
      throw Error("Choose an open sidebar or chat panel.");
    }
    if (command.group === "view" && command.args.op === "panel") {
      const { panel, visibility: value } = command.args;
      const show = visibility(value);
      if (panel === "inspector") {
        ui.setControls(show);
        return;
      }
      if (panel === "chat") {
        dock?.setOpen(show);
        return;
      }
    }
    if (command.group === "comment" || (command.group === "view" &&
        ["select", "page", "tree", "fit", "token", "annotate"].includes(command.args.op))) {
      const key = canvasKey(active);
      await openCanvasDocument(active).synchronize();
      await waitForCanvasEditor(key, embedded);
    }
    if (command.group === "view" && (command.args.op === "token" || command.args.op === "token-search"))
      return canvasWindowPart("theme", req, embedded);
    if (command.group === "view" && command.args.op === "toolbar") return canvasWindowPart("palette", req);
    if (command.group === "view" && command.args.op === "annotate") return canvasWindowPart("ask", req, embedded);
    if (command.group === "view") return canvasWindowPart("editor", req, embedded);
    if (command.group === "comment") return canvasWindowPart("markup", req, embedded);
    if (!dock) throw Error("Canvas conversation is unavailable.");
    if (command.group === "generate") {
      if (!command.args.accept_plan_usage) throw Error(GENERATION_DISCLOSURE);
      return submitCanvasGeneration(() => invoke("canvas_generate_image", {
        sessionId: dock.active, project: active.project, folder: active.folder, canvas: active.name,
        prompt: command.args.prompt, harness: ui.harness, acceptPlanUsage: true, layer: command.args.layer, fill: command.args.fill,
      }), ui.send);
    }
    const chat = command.args;
    switch (chat.op) {
      case "list":
        return { active: dock.active, tabs: dock.tabs };
      case "new": {
        const id = crypto.randomUUID();
        dock.add(id, true);
        return { id };
      }
      case "open": {
        const sessions = await invoke<SessionIndexItem[]>(
          "list_session_index_items",
          { archived: false },
          "local",
        );
        if (!sessions.some((s) => s.sessionId === chat.id && s.projectPath === project && !s.hidden))
          throw Error("Unknown conversation in this project.");
        flushSync(() => dock.add(chat.id, false));
        return;
      }
      case "close":
      case "select":
        if (!dock.tabs.some((t) => t.id === chat.id)) throw Error("Conversation tab is not open.");
        if (chat.op === "select") {
          dock.select(chat.id);
          dock.setOpen(true);
        } else {
          if (chat.id === dock.tabs[0].id) throw Error("The primary canvas conversation stays open.");
          dock.close(chat.id);
        }
        return;
      case "send":
        if (!chat.text.trim()) throw Error("Enter message text.");
        await ui.send(chat.text);
        return;
      case "stop":
        await invoke("interrupt_session", { sessionId: dock.active }, "local");
        return;
    }
  }

  useCanvasWindow(async req => {
    if (req.command.group === "flush")
      return req.canvas ? flushCanvasDocument({ project: req.project, folder: req.folder, name: req.canvas }) : { open: false };
    let used: CanvasFile | undefined;
    const result = await runWindowCommand(req, file => { used = file; });
    return used && req.session_id ? { usedCanvas: used, canvasResult: result ?? { ok: true } } : result;
  });
}
