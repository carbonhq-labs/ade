import { createContext, useContext, useEffect, useLayoutEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { listenLocalRequest } from "./transport";

export type ViewAction =
  | { op: "all-projects" | "refresh" }
  | { op: "width"; panel: string; pixels: number }
  | { op: "token"; id: string | null }
  | { op: "token-search"; query: string }
  | {
      op:
        | "state"
        | "selection"
        | "open"
        | "close"
        | "back"
        | "forward"
        | "fit"
        | "undo"
        | "redo"
        | "save"
        | "reload"
        | "keep-mine";
    }
  | { op: "library"; archived: boolean }
  | { op: "search"; query: string }
  | { op: "layout"; layout: string }
  | { op: "page"; id: string }
  | { op: "tree"; id: string; visibility: string }
  | { op: "select"; id: string | null }
  | { op: "toolbar"; x: number; y: number }
  | { op: "annotate"; note: string; x: number | null; y: number | null; width: number | null; height: number | null }
  | { op: "renderer"; renderer: "Graphics" | "DOM" | "Compare" }
  | { op: "tool"; tool: string }
  | { op: "mode"; mode: string }
  | { op: "pan"; x: number; y: number }
  | { op: "zoom"; factor: number }
  | { op: "panel"; panel: string; visibility: string };
export type WindowRequest = {
  session_id?: string;
  project: string;
  folder: string;
  canvas: string | null;
  command:
    | { group: "generate"; args: { prompt: string; accept_plan_usage: boolean; layer: string | null; fill: string | null } }
    | { group: "view"; args: ViewAction }
    // Sent by the server before an agent command, never by the CLI: save the open editor first.
    | { group: "flush" }
    | { group: "comment"; args: { op: "send"; id: string } }
    | {
        group: "chat";
        args:
          | { op: "list" | "new" | "stop" }
          | { op: "open" | "close" | "select"; id: string }
          | { op: "send"; text: string };
      };
};

export const EmbeddedCanvas = createContext(false);

type WindowPart = "palette" | "ask" | "library" | "editor" | "markup" | "theme" | "chat";
type Handler = (request: WindowRequest) => unknown;
const handlers = new Map<WindowPart, Handler>();
const sessionHandlers = new Map<WindowPart, Handler>();

export function useCanvasWindowPart(part: WindowPart, handler: Handler, enabled = true) {
  const embedded = useContext(EmbeddedCanvas);
  useLayoutEffect(() => {
    if (!enabled || (embedded && !["editor", "markup", "ask"].includes(part))) return;
    const registry = embedded ? sessionHandlers : handlers;
    registry.set(part, handler);
    return () => {
      if (registry.get(part) === handler) registry.delete(part);
    };
  }, [part, handler, enabled, embedded]);
}

const missingFeatures: Partial<Record<WindowPart, string>> = { palette: "Moving the toolbar" };

export function canvasWindowPart(part: WindowPart, req: WindowRequest, embedded = false) {
  const handler = (embedded ? sessionHandlers : handlers).get(part);
  if (!handler && req.command.group === "view") {
    const feature = missingFeatures[part];
    if (feature) throw Error(feature + " is not in the new canvas editor yet.");
  }
  if (!handler && part === "theme") throw Error("Open Theme in the Canvas workspace sidebar first.");
  if (!handler) throw Error("Open the canvas " + part + " first.");
  return flushSync(() => handler(req));
}

export function visibility(value: string) {
  if (value === "show") return true;
  if (value === "hide") return false;
  throw Error("Choose show or hide.");
}

export function useCanvasWindow(handler: Handler) {
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  useEffect(() => {
    const off = listenLocalRequest<WindowRequest>("canvas-command", (request) => flushSync(() => latest.current(request)));
    return () => {
      void off.then((remove) => remove());
    };
  }, []);
}

type EditorStatus = { key: string; ready: boolean; error: string };
const editors = new Map<boolean, EditorStatus>();
const updates = new Set<() => void>();

export function useEditorStatus(key: string, ready: boolean, error: string) {
  const embedded = useContext(EmbeddedCanvas);
  useLayoutEffect(() => {
    const status = { key, ready, error };
    editors.set(embedded, status);
    for (const notify of updates) notify();
    return () => {
      if (editors.get(embedded) === status) editors.delete(embedded);
    };
  }, [key, ready, error, embedded]);
}

/** An open command can mount a lazy editor and then start its first document read. */
export function waitForCanvasEditor(key: string, embedded = false) {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: string) => {
      clearTimeout(timeout);
      updates.delete(check);
      if (error) reject(Error(error));
      else resolve();
    };
    const check = () => {
      const editor = editors.get(embedded);
      if (editor?.key !== key) return;
      if (editor.error) finish(editor.error);
      else if (editor.ready) finish();
    };
    const timeout = setTimeout(() => finish("The target canvas did not finish opening."), 15000);
    updates.add(check);
    check();
  });
}
