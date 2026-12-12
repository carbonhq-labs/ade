import React from "react";
import ReactDOM from "react-dom/client";
import { CanvasLibrary, CanvasTabs } from "@/components/canvases/CanvasLibrary";
import { newLayer, type Document, type Layer } from "@/components/canvases/document";
import { normalizePath } from "@/components/canvases/vectorPath";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { useCanvasLibrary } from "@/hooks/useCanvasLibrary";
import type { Project } from "@/types/events";
import "../App.css";

// The canvas dashboard over a faked project, for judging each card's preview of its first page,
// and for renaming from a card's ⋯ menu, a tab or the editor header (CBN-335). "Empty" is taken.
// Real canvases join the generated ones when copied in first:
//   mkdir -p node_modules/.cache/canvas-library && cp <project>/canvases/*.canvas.json node_modules/.cache/canvas-library/
//   and an index.json there listing their names, without the extension.

const project = "/Users/demo/carbon";
const projects: Project[] = [{ name: "carbon", path: project, folders: [], icon: null, color: null, pinned: false, space: null, lastSelected: "" } as unknown as Project];

function layer(kind: Layer["kind"], page: string, parent: Layer | null, x: number, y: number, look: Record<string, string>, fill: string, patch: Partial<Layer> = {}) {
  const l = { ...newLayer(kind, page, parent?.id ?? null, x, y), ...patch };
  if (kind === "Text") l.style.width = "max-content";
  l.style = { ...l.style, ...look };
  l.effects[0].fields.color = fill;
  return l;
}

function twoPages(): Document {
  const card = layer("Frame", "p1", null, 0, 0, { width: "640px", height: "400px", borderRadius: "24px" }, "#ff7a45");
  const title = layer("Text", "p1", card, 40, 40, { fontSize: "48px", fontWeight: "600" }, "#ffffff", { text: "First page" });
  const other = layer("Rectangle", "p2", null, 0, 0, { width: "400px", height: "400px" }, "#2f6bff");
  return {
    version: 1,
    pages: [{ id: "p1", name: "One", background: "#f6f5f2" }, { id: "p2", name: "Two", background: "#111111" }],
    elements: [card, title, other],
    tokens: [],
  };
}

function huge(): Document {
  const triangle = { d: normalizePath("M8 0L16 16L0 16Z"), width: 16, height: 16, fillRule: "nonzero" as const };
  const elements = Array.from({ length: 3000 }, (_, i) => {
    const v = layer("Vector", "p1", null, (i % 60) * 24, Math.floor(i / 60) * 24, { width: "16px", height: "16px" }, "#7c5cff", { path: triangle });
    v.effects[1].enabled = false;
    return v;
  });
  return { version: 1, pages: [{ id: "p1", name: "Huge", background: "#e4e2dd" }], elements, tokens: [] };
}

const empty: Document = { version: 1, pages: [{ id: "p1", name: "Page 1", background: "#282828" }], elements: [], tokens: [] };
const day = 86_400_000;
const docs = new Map<string, { content: string; modified: number }>([
  ["Two pages", { content: JSON.stringify(twoPages()), modified: Date.now() - 60_000 }],
  ["Huge page", { content: JSON.stringify(huge()), modified: Date.now() - day }],
  ["Empty", { content: JSON.stringify(empty), modified: Date.now() - 2 * day }],
]);
// Vite answers a missing file with the app's HTML, so a failed parse means no real canvases.
const real = await fetch("/node_modules/.cache/canvas-library/index.json").then((r) => (r.ok ? (r.json() as Promise<string[]>) : [])).catch(() => []);
for (const [i, name] of real.entries()) docs.set(name, { content: "", modified: Date.now() - (3 + i) * day });

(window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (outer: string, outerArgs: Record<string, unknown>) => {
    const wrapped = outer === "server_invoke";
    const cmd = wrapped ? (outerArgs.cmd as string) : outer;
    const args = (wrapped ? outerArgs.args : outerArgs) as Record<string, unknown>;
    if (cmd === "canvas_library")
      return { folders: [], canvases: [...docs].map(([name, { modified }]) => ({ folder: "", name, modified, archived: false })) };
    if (cmd === "read_canvas_document") {
      const entry = docs.get(String(args.name));
      if (!entry) throw Error("No such canvas.");
      if (!entry.content) entry.content = await (await fetch(`/node_modules/.cache/canvas-library/${encodeURIComponent(String(args.name))}.canvas.json`)).text();
      return entry.content;
    }
    if (cmd === "change_canvas_library") {
      const action = args.action as { kind: string; name: string; to: string };
      if (action.kind !== "rename") throw Error("The demo only renames.");
      const to = action.to.trim();
      if (to !== action.name && docs.has(to)) throw Error(`A canvas named ${to} already exists here`);
      const entry = docs.get(action.name);
      if (!entry) throw Error("No such canvas.");
      docs.delete(action.name);
      docs.set(to, { ...entry, modified: Date.now() });
      console.log("rename", action.name, "→", to);
      return to;
    }
    if (cmd === "list_servers") return [];
    if (cmd.startsWith("plugin:event|")) return 1;
    return null;
  },
};

function Demo() {
  const library = useCanvasLibrary(projects, true);
  return (
    <div className="app-shell relative flex h-screen flex-col bg-background" style={{ "--titlebar-h": "0px" } as React.CSSProperties}>
      <DemoThemeBar />
      <div className="flex h-9 shrink-0 items-center px-2">
        <CanvasTabs library={library} alignX={0} />
      </div>
      <div className="flex min-h-0 flex-1">
        <CanvasLibrary library={library} projects={projects} collapsed={false} controlsOpen visible
          onAttach={() => {}} onSidebarWidth={() => {}} />
      </div>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <TooltipProvider>
    <Demo />
  </TooltipProvider>,
);
