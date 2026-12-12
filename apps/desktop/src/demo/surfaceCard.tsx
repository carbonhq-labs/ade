import React, { useEffect, useMemo, useState } from "react";
import ReactDOM from "react-dom/client";

import TurnBlock from "@/components/chat/TurnBlock";
import { newLayer, type Document } from "@/components/canvases/document";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { ChatSessionContext } from "@/hooks/useChatSession";
import { setSurfaceOpener, type SurfaceTarget } from "@/lib/surfaceOpen";
import { buildTranscript } from "@/lib/transcript";
import type { AgentEvent, ToolSurface } from "@/types/events";
import "../App.css";

/// The browser and canvas cards a run of `carbon browser` and `carbon canvas`
/// calls draws in the transcript (CBN-337), played through the real
/// `buildTranscript` and `TurnBlock`. Frames are pages drawn here; the canvas
/// is a faked file whose card grows by one shape per command.

type Payload = AgentEvent["payload"];
type Beat = { wait: number; payload: Payload };

/// A stand-in web page as the agent's tab would look after `step`.
function frame(step: number, dialog: boolean): string {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 640;
  const g = c.getContext("2d")!;
  g.fillStyle = "#1e1f22";
  g.fillRect(0, 0, 1024, 640);
  g.fillStyle = "#2b2d31";
  g.fillRect(0, 0, 220, 640);
  g.fillStyle = "#3a3c42";
  for (let i = 0; i < 8; i++) g.fillRect(16, 64 + i * 40, 188, 24);
  g.fillStyle = "#dbdee1";
  g.font = "600 22px system-ui";
  g.fillText("Acme community", 20, 36);
  g.font = "16px system-ui";
  g.fillText(`# general · step ${step}`, 248, 36);
  if (dialog) {
    g.fillStyle = "rgba(0,0,0,0.6)";
    g.fillRect(0, 0, 1024, 640);
    g.fillStyle = "#313338";
    g.fillRect(352, 170, 320, 300);
    g.fillStyle = "#dbdee1";
    g.font = "600 18px system-ui";
    g.fillText("Create channel", 372, 204);
    g.fillStyle = "#1e1f22";
    g.fillRect(372, 330, 280, 36);
    g.fillStyle = "#5865f2";
    g.fillRect(512, 420, 140, 32);
  }
  return c.toDataURL("image/jpeg", 0.8);
}

let canvasRevision = 0;

function canvasDoc(): Document {
  const elements = Array.from({ length: Math.min(canvasRevision, 4) + 1 }, (_, i) => {
    const l = newLayer(i === 0 ? "Frame" : "Rectangle", "p1", null, i * 140, i === 0 ? 0 : 80);
    l.style = { ...l.style, width: i === 0 ? "620px" : "120px", height: i === 0 ? "360px" : "120px", borderRadius: "16px" };
    l.effects[0].fields.color = ["#f6f5f2", "#ff7a45", "#2f6bff", "#22a06b", "#7c5cff"][i];
    return l;
  });
  return { version: 1, pages: [{ id: "p1", name: "Page 1", background: "#e4e2dd" }], elements, tokens: [] };
}

(window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  convertFileSrc: (path: string) => path,
  invoke: async (outer: string, outerArgs: Record<string, unknown>) => {
    const cmd = outer === "server_invoke" ? (outerArgs.cmd as string) : outer;
    if (cmd === "read_canvas_document") return JSON.stringify(canvasDoc());
    return null;
  },
};

const prompt = (text: string): Payload => ({
  type: "user_message", text, images: [], issues: [], mcpServers: [], baseline: null, queued: false, from: null, cwd: null,
});

function script(described: boolean): Beat[] {
  const beats: Beat[] = [];
  let n = 0;
  const say = (wait: number, payload: Payload) => beats.push({ wait, payload });
  const msg = (text: string) => say(1200, { type: "assistant_text", block: null, text });
  const step = (command: string, description: string, surface: ToolSurface | null, ms = 900) => {
    const callId = `c${n++}`;
    say(500, {
      type: "tool_call_started", callId, name: "Bash", toolType: "shell",
      input: described ? { command, description } : { command }, rawInput: null, title: null,
    });
    say(ms, {
      type: "tool_call_completed", callId,
      result: { text: "ok", isError: false, structured: null, exitCode: 0, durationMs: ms, images: [], ...(surface ? { surface } : {}) },
    });
  };
  const page = (i: number, dialog = false): ToolSurface =>
    ({ kind: "browser", frame: frame(i, dialog), url: "https://chat.example.com/channels/acme", title: "Acme community" });
  const board: ToolSurface = { kind: "canvas", canvas: { project: "/Users/demo/carbon", folder: "", name: "Launch poster", archived: false } };

  say(0, prompt("Set up a #launch channel in the community server, then sketch the launch poster on the canvas."));
  msg("I'll resume in the signed-in tab and check the server before creating channels, so I can avoid duplicates.");
  step("carbon browser open https://chat.example.com/channels/acme", "Open the community server", page(1));
  step("carbon browser snapshot -i", "Read the channel list", page(2));
  msg("No #launch yet. Opening the channel form.");
  step("carbon browser click @e12", "Checking channel creation options in the server", page(3, true), 1400);
  step("carbon browser fill @e31 launch", "Name the channel", page(4, true));
  msg("The channel form is open and named. Now the poster.");
  step("carbon canvas create \"Launch poster\"", "Create the poster canvas", board);
  step("carbon canvas layer add rect", "Add the headline block", board);
  step("ls assets", "Look for the logo", null);
  step("carbon canvas layer add rect", "Add the date block", board);
  // Back to the browser after other work: the one card at the top takes it.
  step("carbon browser snapshot -i", "Check the form is still filled in", page(4, true));
  msg("Both are ready: #launch is filled in and waiting for your click, and the poster has its first blocks.");
  say(300, {
    type: "turn_completed", status: "success", stopReason: "end_turn",
    finalText: "Both are ready: #launch is filled in and waiting for your click, and the poster has its first blocks.",
    usage: null, durationMs: 20000, head: null, authFailed: false,
  } as Payload);
  return beats;
}

function Demo() {
  const [described, setDescribed] = useState(true);
  const beats = useMemo(() => script(described), [described]);
  const [shown, setShown] = useState(beats.length);
  const [playing, setPlaying] = useState(false);
  const [opened, setOpened] = useState<SurfaceTarget | null>(null);

  useEffect(() => {
    setSurfaceOpener(setOpened);
    return () => setSurfaceOpener(null);
  }, []);
  useEffect(() => {
    if (!playing || shown >= beats.length) return setPlaying(false);
    const timer = setTimeout(() => setShown((s) => s + 1), beats[shown].wait);
    return () => clearTimeout(timer);
  }, [playing, shown, beats]);

  const events = beats.slice(0, shown).map((beat, i): AgentEvent => ({
    id: `e${i}`, sessionId: "demo", harness: "claude_code", seq: i, ts: "2026-12-05T00:00:00Z",
    turnId: null, subagent: null, payload: beat.payload,
  }) as AgentEvent);
  canvasRevision = events.filter((e) => e.payload.type === "tool_call_completed" && e.payload.result.surface?.kind === "canvas").length;
  const running = !events.some((e) => e.payload.type === "turn_completed");
  const t = buildTranscript(events, running);

  return (
    <div className="flex min-h-screen flex-col gap-5 bg-background p-6 pb-40 text-foreground">
      <DemoThemeBar />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => { setShown(1); setPlaying(true); }}>Play</Button>
        <Button size="sm" variant="secondary" onClick={() => { setPlaying(false); setShown(beats.length); }}>Finished</Button>
        <Button size="sm" variant="secondary" onClick={() => setDescribed((d) => !d)}>
          {described ? "Steps described (Claude Code)" : "No descriptions (Codex)"}
        </Button>
        <input type="range" min={1} max={beats.length} value={shown} className="w-64"
          onChange={(e) => { setPlaying(false); setShown(Number(e.target.value)); }} />
        <span className="text-xs text-muted-foreground tabular-nums">{shown} / {beats.length} · {running ? "running" : "finished"}</span>
        <span className="text-xs text-muted-foreground" data-opened>
          {opened ? `Opened ${opened.kind === "browser" ? `the browser at ${opened.url}` : `canvas ${opened.canvas.name}`}` : "Click a card"}
        </span>
      </div>
      <ChatSessionContext.Provider value={{ sessionId: "demo", cwd: "/Users/demo/carbon" }}>
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
          {t.turns.map((turn) => (
            <TurnBlock key={turn.key} turn={turn} subagentById={t.subagentById} resultByCallId={t.resultByCallId}
              editsByCallId={t.editsByCallId} onOpenSubagent={() => {}} onOpenSession={() => {}} />
          ))}
        </div>
      </ChatSessionContext.Provider>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <TooltipProvider>
      <Demo />
    </TooltipProvider>
  </React.StrictMode>,
);
