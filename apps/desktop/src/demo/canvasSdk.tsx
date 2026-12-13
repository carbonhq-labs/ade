import React, { useRef, useState, type MutableRefObject } from "react";
import ReactDOM from "react-dom/client";
import { newEffect, newLayer, type Document, type Layer } from "@/components/canvases/document";
import { normalizePath } from "@/components/canvases/vectorPath";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { CanvasEditor } from "@/components/canvases/sdk/CanvasEditor";
import type { CanvasSdkApi } from "@/components/canvases/sdk/parts";
import { openCanvasDocument, useCanvasDocument } from "@/components/canvases/useCanvasDocument";
import { useAnnotations } from "@/hooks/useAnnotations";
import DraftAnnotationPill from "@/components/composer/DraftAnnotationPill";
import { CanvasCommentTarget, CanvasComposerSlot } from "@/lib/canvasChat";
import { EmbeddedCanvas } from "@/lib/canvasWindow";
import { agentBuildsPoster } from "@/demo/canvasSdk/agentRun";
import { posterLayers } from "@/demo/canvasSdk/poster";
import { runChecks, type Disk } from "@/demo/canvasSdk/check";
import { Button } from "@/components/ui/button";
import "../App.css";

function layer(kind: Layer["kind"], parent: Layer | null, x: number, y: number, patch: Partial<Layer> & { look?: Record<string, string>; fill?: string } = {}) {
  const { look, fill, ...rest } = patch;
  const l = { ...newLayer(kind, "page-1", parent?.id ?? null, x, y), ...rest };
  if (kind === "Text") l.style.width = "max-content";
  if (look) l.style = { ...l.style, ...look };
  if (fill) l.effects[0].fields.color = fill;
  return l;
}

const home = layer("Frame", null, 0, 0, { name: "Home", look: { width: "390px", height: "720px", borderRadius: "24px" }, fill: "#f6f5f2" });
const title = layer("Text", home, 24, 56, { name: "Title", text: "Good morning", look: { fontSize: "32px", fontWeight: "600" }, fill: "#1c1b19" });
const subtitle = layer("Text", home, 24, 104, { name: "Subtitle", text: "Three tasks need you today.", fill: "#6c6a65" });
const card = layer("Rectangle", home, 24, 156, { name: "Card", look: { width: "342px", height: "180px", borderRadius: "18px" }, fill: "#ff7a45" });
card.effects.push({ ...newEffect("Shadow"), fields: { ...newEffect("Shadow").fields, y: "8px", blur: "24px", color: "#ff7a4555" } });
const cardText = layer("Text", home, 48, 180, { name: "Card label", text: "Design review\n2:30 pm", look: { fontSize: "20px", fontWeight: "600" }, fill: "#ffffff" });
// A styled run, so the board and the checks have rich text to draw and edit: the time, darker and lighter.
cardText.runs = [{ start: 14, end: 21, style: { color: "#5a1f06", fontWeight: "400" } }];
const row1 = layer("Rectangle", home, 24, 360, { name: "Row 1", look: { width: "342px", height: "64px", borderRadius: "14px" }, fill: "#ffffff" });
const row2 = layer("Rectangle", home, 24, 436, { name: "Row 2", look: { width: "342px", height: "64px", borderRadius: "14px" }, fill: "#ffffff" });
const blob = layer("Vector", home, 270, 600, {
  name: "Blob",
  path: { d: normalizePath("M48 0C78 4 96 26 92 54 88 84 60 98 34 92 8 86-4 60 2 36 8 12 24-2 48 0Z"), width: 96, height: 96, fillRule: "nonzero" },
  look: { width: "96px", height: "96px" },
  fill: "#7c5cff",
});
blob.effects[1].enabled = false;

const detail = layer("Frame", null, 450, 0, { name: "Detail", look: { width: "390px", height: "720px", borderRadius: "24px" }, fill: "#1c1b19" });
const back = layer("Text", detail, 24, 56, { name: "Back", text: "← Today", fill: "#bdbab3" });
const hero = layer("Rectangle", detail, 24, 104, { name: "Hero", look: { width: "342px", height: "240px", borderRadius: "20px" }, fill: "#2f6bff" });
const heading = layer("Text", detail, 24, 368, { name: "Heading", text: "Design review", look: { fontSize: "28px", fontWeight: "600" }, fill: "#f6f5f2" });

const sticky = layer("Rectangle", null, 900, 40, { name: "Note", look: { width: "180px", height: "140px", borderRadius: "6px" }, fill: "#ffd84d" });
const stickyText = layer("Text", null, 914, 56, { name: "Note text", text: "Drag me, or drag\na rectangle across\nboth frames.", fill: "#3a3000" });

// Auto layout, as in Figma: a wordmark that hugs its two children, and a padded row of cards.
const hug = { width: "fit-content", height: "fit-content", overflow: "visible" };
const wordmark = layer("Frame", null, 0, 790, {
  name: "Wordmark",
  look: { ...hug, display: "flex", flexDirection: "row", alignItems: "center", justifyContent: "flex-start", gap: "6px" },
  fill: "transparent",
});
const mark = layer("Vector", wordmark, 0, 0, {
  name: "Mark",
  path: { d: normalizePath("M13 0A13 13 0 1 1 13 26A13 13 0 1 1 13 0ZM13 7A6 6 0 1 0 13 19A6 6 0 1 0 13 7Z"), width: 26, height: 26, fillRule: "evenodd" },
  look: { width: "26px", height: "26px" },
  fill: "#1c1b19",
});
mark.effects[1].enabled = false;
const word = layer("Text", wordmark, 0, 0, { name: "Carbon", text: "Carbon", look: { fontSize: "22px", fontWeight: "600" }, fill: "#1c1b19" });
const variants = layer("Frame", null, 0, 860, {
  name: "Icon variants",
  look: { ...hug, display: "flex", flexDirection: "row", alignItems: "flex-start", justifyContent: "flex-start", gap: "20px", padding: "20px", borderRadius: "20px" },
  fill: "#1c1b19",
});
const icons = ([["Standard", "#f6f5f2"], ["Dark", "#0b0b0b"], ["Development", "#6b5cff"]] as const).map(([name, fill]) =>
  layer("Rectangle", variants, 0, 0, { name, look: { width: "110px", height: "110px", borderRadius: "24px" }, fill }),
);

const doc: Document = {
  version: 1,
  pages: [
    { id: "page-1", name: "Screens", background: "#e4e2dd" },
    { id: "page-poster", name: "Poster", background: "#1d1d20" },
    { id: "page-2", name: "Scratch", background: "#2a2a2a", comments: [{ id: "scratch-note", x: 65, y: 65, author: "user", text: "Check this corner." }] },
  ],
  elements: [
    home, title, subtitle, card, cardText, row1, row2, blob,
    detail, back, hero, heading,
    sticky, stickyText,
    wordmark, mark, word,
    variants, ...icons,
    ...posterLayers("page-poster"),
    layer("Rectangle", null, 40, 40, { name: "Lonely box", page: "page-2", fill: "#2f6bff" }),
  ],
  tokens: [],
};

// The file behind the editor: what `read_canvas_document` answers and `save_canvas_document`
// writes, with the server's own refusal when the file moved since the editor last read it.
const file = { project: "/Users/demo/carbon", folder: "", name: "Demo" };
const projects = [{ name: "Demo", path: file.project, folders: [], icon: null, color: null, pinned: false, space: null, lastSelected: "", remote: null }];
// `draft` is an agent's preview, kept beside the file as the server keeps it: the document with
// its unsaved edits, and the content it was drafted on.
const stored = { content: JSON.stringify(doc), saves: 0, draft: null as { base: string; content: string; owner: string } | null };
let threadCrop = "";
// `?load=/abs/path.canvas.json` starts the faked file from a real canvas, to reproduce what a reader sees.
const load = new URLSearchParams(location.search).get("load");
if (load) stored.content = await (await fetch("/@fs" + load)).text();
// `?large=N` opens on a page of N small vectors, for measuring the board at size (step 9).
const large = Number(new URLSearchParams(location.search).get("large")) || 0;
if (large) {
  const big = JSON.parse(stored.content) as Document;
  const columns = Math.ceil(Math.sqrt(large));
  const triangle = { d: normalizePath("M8 0L16 16L0 16Z"), width: 16, height: 16, fillRule: "nonzero" as const };
  big.pages.unshift({ id: "page-large", name: `${large} vectors`, background: "#e4e2dd" });
  for (let i = 0; i < large; i++) {
    const v = layer("Vector", null, (i % columns) * 24, Math.floor(i / columns) * 24, { name: "v" + i, page: "page-large", path: triangle, look: { width: "16px", height: "16px" }, fill: "#7c5cff" });
    v.effects[1].enabled = false;
    big.elements.push(v);
  }
  stored.content = JSON.stringify(big);
}
const agentSession = "demo-claude";
const told = () => openCanvasDocument(file).load(true);
const disk: Disk = {
  threadCrop: () => threadCrop,
  read: () => JSON.parse(stored.content) as Document,
  saves: () => stored.saves,
  // An edit made behind the editor's back, as an agent's `carbon canvas layer …` would. Seen, the
  // session re-reads, as it does on `doc_changed`; unseen, the editor's next save conflicts.
  async edit(apply, seen) {
    stored.content = JSON.stringify(apply(disk.read()));
    if (seen) await told();
  },
  // `carbon canvas preview layer …`: each one edits the draft and announces `canvas_preview_changed`.
  async draft(apply, owner = agentSession) {
    const from = stored.draft?.owner === owner && stored.draft.base === stored.content ? stored.draft.content : stored.content;
    stored.draft = { owner, base: stored.content, content: JSON.stringify(apply(JSON.parse(from) as Document)) };
    await told();
  },
  // `preview save` and `preview cancel`.
  async commit() {
    if (stored.draft?.base === stored.content) stored.content = stored.draft.content;
    stored.draft = null;
    await told();
  },
  async drop() {
    stored.draft = null;
    await told();
  },
};
(window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (outer: string, outerArgs: Record<string, unknown>) => {
    const wrapped = outer === "server_invoke";
    const cmd = wrapped ? (outerArgs.cmd as string) : outer;
    const args = (wrapped ? outerArgs.args : outerArgs) as Record<string, unknown>;
    if (cmd === "read_canvas_document")
      return args.includePreview && stored.draft?.base === stored.content
        ? { content: stored.content, preview: stored.draft.content, owner: stored.draft.owner }
        : stored.content;
    // Who owns the draft: the editor names the agent from this session's harness.
    if (cmd === "list_session_index_items") return [{ sessionId: agentSession, harness: "claude_code" }, { sessionId: "demo-codex", harness: "codex" }];
    if (cmd === "save_canvas_document") {
      if (args.previous !== stored.content) throw Error("Canvas changed on disk since it was opened.");
      stored.content = String(args.content);
      stored.saves++;
      return null;
    }
    // The session falls back to the plain save on exactly this answer.
    if (cmd === "save_canvas_document_gzip") throw Error("unknown command");
    if (cmd === "canvas_snapshot") return { name: "crop.png", mimeType: "image/png", size: String(args.png).length, isImage: true,
      preview: "data:image/png;base64," + args.png, path: "/demo/" + crypto.randomUUID() + ".png" };
    if (cmd === "search_files") return [{ name: "DESIGN.md", path: "DESIGN.md" }];
    if (cmd === "read_file") return { kind: "text", text: ":root { --color-paper: #faf8f2; }" };
    if (cmd === "list_servers") return [];
    if (cmd.startsWith("plugin:event|")) return 1;
    return null;
  },
};

const moveNote = (d: Document): Document => ({ ...d, elements: d.elements.map((l) => (l.name === "Note" ? { ...l, x: l.x + 60 } : l)) });

function Status() {
  const { doc: live, saving, conflict } = useCanvasDocument(file);
  return (
    <span data-testid="log" className="ml-auto truncate text-muted-foreground">
      {live ? `${live.elements.length} layers · ${conflict ? "conflict" : saving ? "saving…" : `saved ${stored.saves}×`}` : "opening…"}
    </span>
  );
}

function Demo() {
  const [alt, setAlt] = useState(false);
  const [checks, setChecks] = useState<string[] | null>(null);
  const api = useRef<CanvasSdkApi | null>(null) as MutableRefObject<CanvasSdkApi | null>;
  const [tab, setTab] = useState(false);
  const draftKey = tab ? "demo-session" : "demo-canvas";
  const annotations = useAnnotations(draftKey);
  const [sent, setSent] = useState("");
  const [building, setBuilding] = useState(false);
  const [open, setOpen] = useState(true);
  // Closing lets the session save and go, so reopening reads the file again, as a relaunch does.
  const reopen = async () => {
    setOpen(false);
    await new Promise((r) => setTimeout(r, 600));
    setOpen(true);
    await new Promise((r) => setTimeout(r, 300));
  };
  return (
    <TooltipProvider>
      <div className="app-shell flex h-screen flex-col bg-background">
        <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-ui">
          <strong>Canvas on UI SDK</strong>
          <span className="truncate text-muted-foreground">V H F R T C · Space-drag pans · ⌘Z · ⌘D · Delete</span>
          {open ? <Status /> : <span className="ml-auto text-muted-foreground">closed</span>}
          <Button size="sm" variant="outline" onClick={() => void disk.edit(moveNote, true)}>
            Edit file outside
          </Button>
          <Button size="sm" variant="outline" onClick={() => void disk.edit(moveNote, false)}>
            …unseen
          </Button>
          <Button size="sm" variant="outline" onClick={() => void reopen()}>
            Reopen
          </Button>
          <Button size="sm" variant={tab ? "default" : "outline"} onClick={() => setTab(!tab)}>
            Session tab
          </Button>
          {/* ⌥ can't be held from a script, so screenshots of the distances hold it here. */}
          <Button
            size="sm"
            variant={alt ? "default" : "outline"}
            onClick={() => {
              window.dispatchEvent(new KeyboardEvent(alt ? "keyup" : "keydown", { key: "Alt" }));
              setAlt(!alt);
            }}
          >
            Hold ⌥
          </Button>
          <Button
            size="sm"
            variant={building ? "default" : "outline"}
            disabled={building}
            onClick={async () => {
              setBuilding(true);
              await agentBuildsPoster(api.current!, disk);
              setBuilding(false);
            }}
          >
            {building ? "Claude is building…" : "Agent builds the poster"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={async () => setChecks(await runChecks({ doc: () => openCanvasDocument(file).get().doc!, api: () => api.current!, disk, reopen, file }))}
          >
            Run interaction check
          </Button>
        </div>
        {checks && (
          <pre data-testid="checks" className="max-h-40 overflow-auto border-b border-border px-3 py-2 text-xs" onClick={() => setChecks(null)}>
            {checks.join("\n")}
          </pre>
        )}
        {annotations.length > 0 && <div><DraftAnnotationPill items={annotations} draftKey={draftKey} /></div>}
        {sent && <output data-testid="sent-thread">{sent}</output>}
        <CanvasCommentTarget.Provider value={{ draftKey, send: async (text, capture) => {
          threadCrop = await capture();
          if (!threadCrop.startsWith("iVBOR")) throw Error("Missing thread screenshot.");
          setSent(text);
        } }}>
        <div className="flex min-h-0 flex-1">
          {open &&
            (tab ? (
              // A session's Design tab: no sidebar, no inspector, and the app's composer floating over the stage.
              <EmbeddedCanvas.Provider value={true}>
                <CanvasComposerSlot.Provider
                  value={
                    <div className="ce-composer">
                      <section className="w-80 rounded-xl border border-border bg-popover p-3 shadow-card">
                        <textarea aria-label="Stand-in composer" className="w-full resize-none bg-transparent outline-none" rows={2} placeholder="Stand-in for the floating composer. Type a V, or press Delete." />
                      </section>
                    </div>
                  }
                >
                  <CanvasEditor rememberView={false} apiRef={api} file={{ ...file }} projects={projects} collapsed controlsOpen={false} />
                </CanvasComposerSlot.Provider>
              </EmbeddedCanvas.Provider>
            ) : (
              <CanvasEditor rememberView={false} apiRef={api} file={{ ...file }} projects={projects} collapsed={false} sidebarStyle={{ width: 240 }} />
            ))}
        </div>
        </CanvasCommentTarget.Provider>
        <DemoThemeBar />
      </div>
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Demo />
  </React.StrictMode>,
);
