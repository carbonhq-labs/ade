import React, { useState } from "react";
import ReactDOM from "react-dom/client";
import { CanvasEditor } from "@/components/canvases/sdk/CanvasEditor";
import { CanvasComposer } from "@/components/canvases/CanvasComposer";
import { newEffect, newLayer } from "@/components/canvases/document";
import { Button } from "@/components/ui/button";
import DictateControl from "@/components/composer/DictateControl";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CanvasSummary } from "@/components/canvases/CanvasSummary";
import { CanvasCommentTarget, canvasDraftKey, CanvasComposerSlot, CanvasInspectorSlot, useCanvasChat } from "@/lib/canvasChat";
import { canvasKey } from "@/lib/canvasFile";
import DemoThemeBar from "@/demo/ThemeBar";
import type { ApprovalPolicy, Attachment, Effort, Model, SessionIndexItem } from "@/types/events";
import "../App.css";

const file = { project: "/Users/demo/carbon", folder: "", name: "Home" };
const frame = { ...newLayer("Frame", "page-1", null, 80, 60), name: "Home" };
const card = { ...newLayer("Rectangle", "page-1", frame.id, 24, 24), name: "Card" };
function vector(name: string, x: number, y: number, d: string, width: number, height: number) {
  const layer = newLayer("Vector", "page-1", frame.id, x, y);
  layer.name = name;
  layer.path = { d, width, height, fillRule: "nonzero" };
  Object.assign(layer.style, { width: width + "px", height: height + "px" });
  return layer;
}
const wave = vector("Wave", 28, 155, "M0 30 C20 0 70 0 90 30 L90 75 L0 75 Z", 90, 75);
Object.assign(wave.effects[0].fields, { type: "Linear", color: "#6840d6", end: "#fc85ab" });
wave.effects.push(newEffect("Shadow"));
const line = vector("Dashed line", 170, 65, "M0 40 C25 40 45 0 90 0", 90, 40);
line.effects[0].enabled = false;
Object.assign(line.effects[1].fields, { cap: "round", dash: "6 4" });
const ring = vector("Cutout", 185, 155, "M0 0 L65 0 L65 65 L0 65 Z M15 15 L50 15 L50 50 L15 50 Z", 65, 65);
ring.path!.fillRule = "evenodd";
ring.style.rotate = "15deg";
let saved = JSON.stringify({
  version: 1,
  pages: [{ id: "page-1", name: "Page 1", background: "#282828" }],
  elements: [frame, card, wave, line, ring],
  tokens: [],
});

const sessions = [
  { sessionId: "s-ruler", title: "Fix top ruler number spacing" },
  { sessionId: "s-tokens", title: "Port the colour tokens" },
].map((s) => ({ ...s, projectPath: file.project, cwd: file.project, harness: "codex", branch: null, worktreeName: "canvas-summary", hidden: false, archived: false }) as unknown as SessionIndexItem);

const attachment = (path: string): Attachment => ({
  path,
  name: path.split("/").pop()!,
  mimeType: "text/plain",
  size: 2048,
  isImage: false,
  preview: null,
});

(window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener: () => {},
};
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (outer: string, outerArgs: Record<string, unknown>) => {
    const wrapped = outer === "server_invoke";
    const cmd = wrapped ? (outerArgs.cmd as string) : outer;
    const args = (wrapped ? outerArgs.args : outerArgs) as Record<string, unknown>;
    if (cmd === "canvas_snapshot") return { ...attachment("ask.png"), isImage: true, preview: "data:image/png;base64," + args.png };
    if (cmd === "list_slash_commands") return [{ name: "review", description: "Review the changes", argumentHint: "", aliases: [] }];
    if (cmd === "list_mcp_mentions") return [{ name: "design", scope: "project" }];
    if (cmd === "warm_file_index") return null;
    if (cmd === "read_canvas_document") return saved;
    if (cmd === "save_canvas_document") {
      saved = String(args.content);
      return null;
    }
    if (cmd === "list_session_index_items") return sessions;
    if (cmd === "work_status") return { branch: "worktree-canvas-summary", defaultBranch: "main" };
    if (cmd === "prs_for_branch") return [{ number: 512, title: "Show the pinned summary in the canvas inspector", url: "https://github.com", state: "OPEN", isDraft: false, checks: [], reviews: [], comments: [], threads: [] }];
    if (cmd === "context_breakdown") return null;
    if (cmd === "read_attachments") return (args.paths as string[]).map(attachment);
    if (cmd === "plugin:dialog|open") return ["/Users/demo/notes/ruler-spec.md"];
    if (cmd === "paste_attachments") return [];
    if (cmd === "search_files" || cmd === "list_servers" || cmd === "list_open_apps") return [];
    if (cmd.startsWith("plugin:event|")) return 1;
    throw new Error(`demo: nothing stubbed for ${cmd}`);
  },
};

const demoModels: Model[] = [
  { id: "gpt56_sol", label: "GPT-5.6 Sol", efforts: ["low", "medium", "high"], defaultEffort: "medium", arg: "gpt-5.6-sol", provider: "", acceptsImages: true, secondary: false, supportsFast: false },
  { id: "gpt56_luna", label: "GPT-5.6 Luna", efforts: [], defaultEffort: null, arg: "gpt-5.6-luna", provider: "", acceptsImages: true, secondary: false, supportsFast: false },
];

const widths = { Wide: "100%", Medium: "1100px", Narrow: "760px", Tight: "380px" } as const;

function Demo() {
  const dock = useCanvasChat(canvasKey(file))!;
  const [width, setWidth] = useState<keyof typeof widths>("Wide");
  const [busy, setBusy] = useState(false);
  const [inspector, setInspector] = useState(true);
  const [fail, setFail] = useState(false);
  const [summary, setSummary] = useState<"none" | "draft" | "live">("draft");
  const [modelId, setModelId] = useState(demoModels[0].id);
  const [effort, setEffort] = useState<Effort | null>("medium");
  const [permissionMode, setPermissionMode] = useState<ApprovalPolicy>("auto");
  const [log, setLog] = useState<string[]>([]);
  const composer = (
    <CanvasComposer
      file={file}
      dock={dock}
      items={sessions}
      cwd={file.project}
      harness="codex"
      issueTrackers={{ linear: false, github: false }}
      transcript={() => (
        <div className="h-full overflow-auto p-3">
          {log.filter(line => line.startsWith(dock.active + ":")).map((line, index) =>
            <p key={index}>{line.slice(dock.active.length + 2)}</p>)}
        </div>
      )}
      modelTakesImages
      busy={busy}
      send={async (text, attachments, annotations) => {
        await new Promise((r) => setTimeout(r, 600));
        if (fail) throw Error("This conversation is no longer available.");
        if (!dock.open) dock.setOpen(true);
        dock.sent(dock.active);
        setLog((l) => [...l, `${dock.active}: ${text} [${[...attachments.map(a => a.name), ...annotations.map(a => a.note)].join(", ")}]`]);
        return dock.active;
      }}
      onStop={async () => setBusy(false)}
      onOpenInTasks={() => setLog((l) => [...l, `open in Tasks: ${dock.active}`])}
      dictation={
        <DictateControl state="idle" level={0} savedAudio={null} onStart={() => setLog((l) => [...l, "dictate"])}
          onStop={() => {}} onCancel={() => {}} onRetry={() => {}} onReveal={() => {}} />
      }
      dictating={false}
      onCancelRecording={() => false}
      appError={null}
      onDismissAppError={() => {}}
      picker={{
        models: demoModels, modelId, effort, fast: false, fastNote: null, permissionMode,
        contextUsage: { used: 42000, max: 200000 }, loadingModels: false,
        onPick: pick => {
          if (pick.modelId) setModelId(pick.modelId);
          if (pick.effort !== undefined) setEffort(pick.effort);
          if (pick.permissionMode) setPermissionMode(pick.permissionMode);
        },
        onRefreshModels: () => {}, onReloadModels: () => {}, onSeedProvider: () => {},
      }}
    />
  );
  return (
    <TooltipProvider>
      <div className="app-shell relative flex h-screen flex-col bg-background">
        <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2 text-ui">
          {(Object.keys(widths) as (keyof typeof widths)[]).map((w) => (
            <Button key={w} size="sm" variant={w === width ? "default" : "outline"} onClick={() => setWidth(w)}>
              {w}
            </Button>
          ))}
          <Button size="sm" variant={inspector ? "default" : "outline"} onClick={() => setInspector(!inspector)}>
            Inspector
          </Button>
          <Button size="sm" variant={busy ? "default" : "outline"} onClick={() => setBusy(!busy)}>
            Turn running
          </Button>
          <Button size="sm" variant={fail ? "default" : "outline"} onClick={() => setFail(!fail)}>
            Fail sends
          </Button>
          {(["none", "draft", "live"] as const).map((s) => (
            <Button key={s} size="sm" variant={s === summary ? "default" : "outline"} onClick={() => setSummary(s)}>
              Summary: {s}
            </Button>
          ))}
          <span data-testid="log" className="truncate text-muted-foreground">
            {log.at(-1) ?? "Nothing sent yet"}
          </span>
        </div>
        <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 border-r border-hairline" style={{ width: widths[width] }}>
            <CanvasCommentTarget.Provider value={{ draftKey: canvasDraftKey(file, dock), send: async () => {} }}>
            <CanvasComposerSlot.Provider value={composer}>
            <CanvasInspectorSlot.Provider value={summary !== "none" && (
              <CanvasSummary sessionId={summary === "live" ? sessions[0].sessionId : dock.active} draft={summary === "draft"}
                item={summary === "live" ? sessions[0] : undefined}
                pane={{ session: null, busy, working: null, backgroundTaskCount: 0, liveTaskIds: new Set(), compacting: false, apiRetry: null, queuedMessages: [] }}
                project={file.project} projectName="carbon" environment="This Mac" harness="codex" ensureLoaded={() => {}}
                onOpen={(tab) => setLog((l) => [...l, `open ${tab} in Tasks`])} />
            )}>
              <CanvasEditor
                file={file}
                projects={[]}
                collapsed
                controlsOpen={inspector}
                sidebarStyle={{ width: 240 }}
                resizeHandle={null}
                libraryError=""
              />
            </CanvasInspectorSlot.Provider>
            </CanvasComposerSlot.Provider>
            </CanvasCommentTarget.Provider>
          </div>
        </div>
        <div className="shrink-0 [&>div]:static [&>div]:flex-row [&>div]:items-center">
          <DemoThemeBar />
        </div>
      </div>
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Demo />
  </React.StrictMode>,
);
