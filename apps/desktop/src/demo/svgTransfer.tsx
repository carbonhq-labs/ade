import { createRoot } from "react-dom/client";
import { useState } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CanvasEditor } from "@/components/canvases/sdk/CanvasEditor";
import { openCanvasDocument } from "@/components/canvases/useCanvasDocument";
import { exportSvg } from "@/components/canvases/svgExport.js";
import { importSvg } from "@/components/canvases/svgImport.js";
import { VectorShape } from "@/components/canvases/VectorShape";
import DemoThemeBar from "./ThemeBar";
import "../App.css";

const file = { project: "/demo", folder: "", name: "SVG transfer" };
const fixtures = import.meta.glob<string>("../components/canvases/fixtures/svg/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});
let saved = JSON.stringify({ version: 1, elements: [] });
Object.assign(window, {
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
  __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    invoke: async (outer: string, input: Record<string, unknown>) => {
      const cmd = outer === "server_invoke" ? input.cmd : outer;
      const args = outer === "server_invoke" ? (input.args as Record<string, unknown>) : input;
      if (cmd === "read_canvas_document") return saved;
      if (cmd === "save_canvas_document") saved = String(args.content);
      if (cmd === "save_canvas_document_gzip") throw Error("unknown command");
      return 1;
    },
  },
});
function Demo() {
  const [markup, setMarkup] = useState(""),
    [original, setOriginal] = useState("");
  const [check, setCheck] = useState("");
  async function checkDrop() {
    const board = document.querySelector(".cs-board");
    const session = openCanvasDocument(file);
    const before = session.get().doc;
    if (!board || !before) return;
    const box = board.getBoundingClientRect();
    const data = new DataTransfer();
    for (const name of ["first.svg", "second.svg"]) {
      data.items.add(new File([Object.values(fixtures)[0]], name, { type: "image/svg+xml" }));
    }
    board.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: data,
        clientX: box.left + 100,
        clientY: box.top + 100,
      }),
    );
    const deadline = performance.now() + 2000;
    while (session.get().doc === before && performance.now() < deadline) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    const frames =
      session
        .get()
        .doc?.elements.slice(before.elements.length)
        .filter((l) => l.kind === "Frame") ?? [];
    const staggered =
      frames.length === 2 && frames[1].x - frames[0].x === 16 && frames[1].y - frames[0].y === 16;
    const undone = frames.length > 0 && session.travel(false) && session.get().doc === before;
    setCheck(
      staggered && undone ? "Pass — two staggered frames, one undo." : "Fail — drop or undo differed.",
    );
  }
  function paste(source: string) {
    const board = document.querySelector(".cs-board");
    if (!board) return;
    const data = new DataTransfer();
    data.setData("image/svg+xml", source);
    board.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    board.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    setOriginal(source);
    setMarkup("");
  }
  async function copy() {
    const doc = openCanvasDocument(file).get().doc;
    const frame = doc?.elements.filter((l) => l.kind === "Frame").at(-1);
    if (!doc || !frame) return;
    const result = exportSvg(doc, frame.id);
    setMarkup(result);
    await navigator.clipboard.writeText(result);
  }
  const layers = markup ? importSvg(markup, { page: "page-1" }).layers : [];
  return (
    <TooltipProvider>
      <main className="flex h-screen flex-col bg-background text-foreground">
        <div className="flex gap-3 p-3">
          {Object.entries(fixtures).map(([path, source]) => (
            <button key={path} onClick={() => paste(source)}>
              {path.split("/").at(-1)}
            </button>
          ))}
          <button onClick={copy}>Copy as SVG</button>
          <button onClick={checkDrop}>Run drop check</button>
          <output>{check}</output>
        </div>
        <div className="flex min-h-0 flex-1">
          <CanvasEditor file={file} projects={[]} collapsed />
        </div>
        <div className="flex gap-4 p-3">
          {original && (
            <figure>
              <figcaption>Original SVG</figcaption>
              <img
                alt="Original fixture"
                width={layers[0] ? parseFloat(layers[0].style.width) : undefined}
                src={"data:image/svg+xml," + encodeURIComponent(original)}
              />
            </figure>
          )}
          {markup && (
            <>
              <figure>
                <figcaption>Re-import</figcaption>
                <div
                  style={{
                    position: "relative",
                    width: layers[0].style.width,
                    height: layers[0].style.height,
                  }}
                >
                  {layers.slice(1).map((l) => (
                    <div
                      key={l.id}
                      style={{
                        position: "absolute",
                        left: l.x,
                        top: l.y,
                        width: l.style.width,
                        height: l.style.height,
                      }}
                    >
                      <VectorShape layer={l} tokens={[]} zoom={1} />
                    </div>
                  ))}
                </div>
              </figure>
              <textarea className="flex-1" aria-label="Exported SVG" value={markup} readOnly />
            </>
          )}
        </div>
        <div className="shrink-0 [&>div]:static [&>div]:flex-row [&>div]:items-center">
          <DemoThemeBar />
        </div>
      </main>
    </TooltipProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Demo />);
