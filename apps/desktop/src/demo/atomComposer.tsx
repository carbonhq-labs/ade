import { useMemo, useRef, useState } from "react";
import ReactDOM from "react-dom/client";

import ChatInput from "@/components/ChatInput";
import { AtomConversation } from "@/components/atoms/AtomConversation";
import { NO_PLACE } from "@/components/canvases/CanvasComposer";
import ComposerToolbar, { AddContext } from "@/components/composer/ComposerToolbar";
import DictateControl from "@/components/composer/DictateControl";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { LOCAL } from "@/lib/transport";
import type { RecorderState } from "@/hooks/useTranscription";
import { models } from "./composerModels";
import type { ApprovalPolicy, Effort, Harness } from "@/types/events";
import "../App.css";
import "@/components/atoms/atoms-workspace.css";

/// The Atom composer as `App` mounts it (`atomComposer`): the real `ChatInput`
/// with its conversation toolbar inside `.atom-conversation`, so the page's own
/// styles apply. Sends and stops are logged above it. **Run checks** reads back
/// radii, transitions, the press rule and the focus edge; **Hold send pressed**
/// applies the send button's own `:active` rules inline for a screenshot.

(window as unknown as { __TAURI_EVENT_PLUGIN_INTERNALS__: unknown }).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
  unregisterListener: () => {},
};
(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  transformCallback: () => 1,
  invoke: async (outer: string, outerArgs: Record<string, unknown>) => {
    const cmd = outer === "server_invoke" ? (outerArgs.cmd as string) : outer;
    if (cmd.startsWith("plugin:event|")) return 1;
    if (cmd === "list_servers" || cmd === "agent_availability") return [];
    if (cmd === "local_server") return { id: "local", status: "connected" };
    return null;
  },
};

const send = () => document.querySelector<HTMLButtonElement>('.atom-composer button[type="submit"], .atom-composer button[aria-label="Stop"]');

/// Every style rule the page loaded whose selector, minus `:active`, matches
/// `el` — so a press can be held for a screenshot, which `carbon browser`
/// cannot do with a real pointer.
function activeRules(el: Element): CSSStyleRule[] {
  // Layered first: unlayered rules win the cascade, so they must be applied last.
  const layered: CSSStyleRule[] = [];
  const unlayered: CSSStyleRule[] = [];
  const walk = (rules: CSSRuleList, inLayer: boolean) => {
    for (const rule of Array.from(rules)) {
      if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue;
      if (rule instanceof CSSStyleRule && rule.selectorText.includes(":active")) {
        try {
          if (el.matches(rule.selectorText.replaceAll(":active", ""))) (inLayer ? layered : unlayered).push(rule);
        } catch { /* a selector the engine can parse but not match against */ }
      }
      if ("cssRules" in rule && rule.cssRules) walk(rule.cssRules as CSSRuleList, inLayer || rule instanceof CSSLayerBlockRule);
    }
  };
  for (const sheet of Array.from(document.styleSheets)) {
    try { walk(sheet.cssRules, false); } catch { /* cross-origin */ }
  }
  return [...layered, ...unlayered];
}

/// Reads back what the fixes promise, as text `carbon browser get text` can read.
async function runChecks(): Promise<string> {
  const lines: string[] = [];
  const row = Array.from(document.querySelectorAll<HTMLElement>(".atom-composer .composer-input-row button"));
  for (const b of row) lines.push(`radius ${b.getAttribute("aria-label")}: ${getComputedStyle(b).borderRadius}`);
  const s = send();
  if (s) {
    lines.push(`send name: ${s.getAttribute("aria-label")}`);
    lines.push(`send transition: ${getComputedStyle(s).transitionProperty} ${getComputedStyle(s).transitionDuration}`);
    const icon = s.querySelector("svg")!;
    lines.push(`icon transition: ${getComputedStyle(icon).transitionProperty} ${getComputedStyle(icon).transitionDuration} ${getComputedStyle(icon).transitionTimingFunction}`);
    lines.push(`press: ${activeRules(s).map((r) => r.style.cssText).join(" | ") || "none"}`);
  }
  const card = document.querySelector<HTMLElement>(".atom-composer .composer-card")!;
  const editor = card.querySelector<HTMLElement>("[contenteditable]")!;
  editor.focus();
  await new Promise((r) => setTimeout(r, 200));
  const focused = getComputedStyle(card).borderColor;
  editor.blur();
  await new Promise((r) => setTimeout(r, 200));
  lines.push(`card border focused: ${focused} / blurred: ${getComputedStyle(card).borderColor}`);
  return lines.join("\n");
}

const WIDTHS = { Full: null, "600px": 600, "480px": 480, "360px": 360, "320px": 320 } as const;

function Demo() {
  const editor = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [held, setHeld] = useState(false);
  const [error, setError] = useState(false);
  const [recorder, setRecorder] = useState<RecorderState>("idle");
  const [width, setWidth] = useState<keyof typeof WIDTHS>("Full");
  const [harness, setHarness] = useState<Harness>("claude_code");
  const [modelId, setModelId] = useState("opus");
  const [effort, setEffort] = useState<Effort | null>("high");
  const [mode, setMode] = useState<ApprovalPolicy>("auto");
  const [log, setLog] = useState<string[]>([]);
  const [pressed, setPressed] = useState(false);
  const [checks, setChecks] = useState("");
  const holdPress = (on: boolean) => {
    const s = send();
    if (!s) return;
    for (const rule of activeRules(s)) {
      for (const prop of Array.from(rule.style)) {
        if (on) s.style.setProperty(prop, rule.style.getPropertyValue(prop));
        else s.style.removeProperty(prop);
      }
    }
    setPressed(on);
  };
  const note = (line: string) => setLog((prev) => [line, ...prev].slice(0, 6));
  const conversation = useMemo(() => ({ editor, sessionId: "s-atlas", look: "carbon", presence: "idle" as const }), []);

  return (
    <TooltipProvider>
      <div className="flex h-screen flex-col bg-background pb-28 text-foreground">
        <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-sm">
          <span className="font-medium">Atom composer</span>
          {([["Busy", busy, setBusy], ["Starting", held, setHeld], ["Error", error, setError]] as const).map(([label, on, set]) => (
            <Button key={label} size="sm" variant={on ? "secondary" : "ghost"} aria-pressed={on} onClick={() => set(!on)}>{label}</Button>
          ))}
          <Button size="sm" variant={recorder === "recording" ? "secondary" : "ghost"} aria-pressed={recorder === "recording"}
            onClick={() => setRecorder(recorder === "recording" ? "idle" : "recording")}>Recording</Button>
          <span className="ml-2 text-muted-foreground">Width</span>
          {(Object.keys(WIDTHS) as (keyof typeof WIDTHS)[]).map((w) => (
            <Button key={w} size="sm" variant={w === width ? "secondary" : "ghost"} aria-pressed={w === width} onClick={() => setWidth(w)}>{w}</Button>
          ))}
          <Button size="sm" variant={pressed ? "secondary" : "ghost"} aria-pressed={pressed} onClick={() => holdPress(!pressed)}>Hold send pressed</Button>
          <Button size="sm" variant="ghost" onClick={() => void runChecks().then(setChecks)}>Run checks</Button>
        </header>
        <div className="flex min-h-0 flex-1 justify-center">
          <AtomConversation value={conversation}>
            <section aria-label="Atlas" className="atom-conversation flex min-w-0 flex-1 flex-col border-x border-dashed border-border"
              style={WIDTHS[width] ? { maxWidth: WIDTHS[width] } : undefined}>
              <div className="chat-messages mx-auto flex min-h-0 w-full flex-1 flex-col justify-end py-4">
                <div className="assistant-prose text-prompt">Morning. Two PRs are waiting on review and the nightly check passed.</div>
                <div className="user-bubble self-end text-prompt">Thanks. Remind me what's blocking the login fix?</div>
                {checks && <pre data-testid="checks" className="text-ui whitespace-pre-wrap text-muted-foreground">{checks}</pre>}
                {log.map((line, i) => <p key={i} data-testid="log" className="truncate text-ui text-muted-foreground">{line}</p>)}
              </div>
              <div className="atom-composer shrink-0">
                <ChatInput
                  inlineContext={<AddContext onAttach={() => note("attach")} />}
                  sessionId="s-atlas"
                  cwd="/Users/me/.carbon/atoms/a1"
                  placeholder="Message Atlas…"
                  held={held ? "Starting…" : null}
                  busy={busy}
                  onSend={(text) => note(`sent: ${JSON.stringify(text)}`)}
                  onStop={() => { note("stop"); setBusy(false); }}
                  dictating={recorder !== "idle"}
                  dictation={
                    <DictateControl state={recorder} level={0.4} savedAudio={null}
                      onStart={() => setRecorder("recording")} onStop={() => setRecorder("idle")}
                      onCancel={() => setRecorder("idle")} onRetry={() => {}} onReveal={() => {}} />
                  }
                  error={error ? "Couldn't reach the agent. The server restarted mid-send; press send again." : null}
                  onDismissError={() => setError(false)}
                  toolbar={
                    <ComposerToolbar
                      {...NO_PLACE}
                      server={LOCAL} projectPath="/Users/me/.carbon/atoms/a1" harness={harness}
                      onHarnessChange={next => {
                        const model = models[next][0];
                        setHarness(next);
                        setModelId(model.id);
                        setEffort(model.defaultEffort);
                      }}
                      models={models[harness]} modelId={modelId} effort={effort}
                      fast={false} fastNote={null} onFastChange={() => {}}
                      onModelChange={(id, e) => { setModelId(id); setEffort(e); }}
                      onRefreshModels={() => {}} onReloadModels={() => {}} onSeedProvider={() => {}} loadingModels={false}
                      permissionMode={mode} onPermissionModeChange={setMode}
                      conversation={{ branch: null, tokens: 98_000 }}
                      contextUsage={{ used: 41_000, max: 200_000 }}
                      isNewSession={false} busy={busy} sessionId="s-atlas"
                    />
                  }
                />
              </div>
            </section>
          </AtomConversation>
        </div>
        <DemoThemeBar />
      </div>
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
