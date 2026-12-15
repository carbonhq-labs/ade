import WorkspaceBackdrop from "@/components/home/WorkspaceBackdrop";
import { useState } from "react";
import ReactDOM from "react-dom/client";
import { Columns2, Ellipsis, Maximize2, PanelLeft, TextCursorInput, Trash2 } from "lucide-react";
import CarbonIcon from "@/components/CarbonIcon";
import { useRovingGroup } from "@/components/ThemeSwatches";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import { clearAnnotations, restoreAnnotations } from "@/hooks/useAnnotations";
import { clearAttachments, restoreAttachments } from "@/hooks/useAttachments";
import { appendToDraft, writeDraft } from "@/hooks/useDraft";
import { focusComposerEnd } from "@/lib/composerFocus";
import LiveComposer, { type Scenario } from "./LiveComposer";
import { draftKey } from "./fixtures";
import "../../App.css";
import "./preview.css";
import "./rail.css";
import "./dock.css";
import "./workspace.css";

const layouts = [
  ["workspace", "Workspace", "M6 4H12 M16 4H30 M44 4H50 M9 13H31 M9 22H22", 46, 22],
  ["prism", "Prism", "M6 17H50 M8 8H29 M8 12H20 M9 22H19 M37 22H40", 46, 22],
  ["stream", "Stream", "M5 18H51 M9 11H11 M16 11H33 M8 23H24 M36 23H47", 46, 11],
  ["rail", "Rail", "M37 3V27 M9 9H27 M9 13H21 M42 9H47 M42 13H47", 45, 22],
  ["masthead", "Masthead", "M5 11H51 M9 7H20 M34 7H46 M9 16H28 M9 20H18", 46, 22],
  ["dock", "Dock", "M9 8H30 M9 12H18 M16 23H25 M29 23H34", 40, 23],
  ["console", "Console", "M9 8L12 11L9 14 M17 13H24 M5 19H51 M9 23H27", 46, 23],
  ["current", "Current", "M9 9H30 M9 13H20 M9 22H18 M29 22H37", 46, 22],
] as const;

const moreStates = [
  ["error", "Send error"], ["waiting", "Usage limit"], ["archived", "Settled task"],
] as const;

function Demo() {
  const [index, setIndex] = useState(() => Math.max(0, layouts.findIndex(([id]) => id === location.hash.slice(1))));
  const [state, setState] = useState<Scenario>(() => location.hash === "#current" ? "idle" : "new");
  const [width, setWidth] = useState(800);
  const extra = moreStates.find(([id]) => id === state);
  function choose(i: number) {
    setIndex(i);
    history.replaceState(null, "", "#" + layouts[i][0]);
  }
  const { refs, onKeyDown } = useRovingGroup(layouts.length, index, choose);

  return (
    <main className="composer-lab flex min-h-dvh flex-col text-foreground">
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-hairline px-6 py-4">
        <h1 className="flex items-center gap-2.5 text-sm font-medium"><CarbonIcon className="size-6" />Composer layouts</h1>
        <div className="lab-theme"><DemoThemeBar /></div>
      </header>
      <div className="lab-layouts" role="radiogroup" aria-label="Layout" onKeyDown={onKeyDown}>
        {layouts.map(([id, name, lines, x, y], i) => (
          <button key={id} type="button" ref={el => { refs.current[i] = el; }}
            role="radio" aria-checked={index === i} tabIndex={index === i ? 0 : -1}
            onMouseDown={e => e.preventDefault()} onClick={() => choose(i)}>
            <svg viewBox="0 0 56 30" aria-hidden="true" fill="none" stroke="currentColor">
              <rect x="4" y={id === "workspace" ? 8 : 3} width="48" height={id === "dock" ? 14 : id === "workspace" ? 19 : 24} rx={id === "console" ? 1 : 4} opacity=".55" />
              {id === "dock" && <rect x="11" y="19" width="34" height="8" rx="3" opacity=".55" />}
              <path d={lines} strokeWidth="1.8" strokeLinecap="round" opacity=".7" />
              <circle cx={x} cy={y} r="2.3" stroke="none" fill="currentColor" />
            </svg>
            {name}
          </button>
        ))}
      </div>
      <section className="lab-stage flex flex-1 items-center justify-center" aria-label="Live composer">
        {layouts[index][0] === "workspace" && state === "new" && <WorkspaceBackdrop />}
        <div className="composer-preview" data-layout={layouts[index][0]} data-state={state} style={{ maxWidth: width }}>
          <LiveComposer state={state} changeState={setState} layout={layouts[index][0]} />
        </div>
      </section>
      <footer className="flex flex-wrap items-center justify-center gap-x-5 gap-y-3 px-4 py-6 text-ui text-muted-foreground">
        <div role="group" aria-label="Task state" className="lab-group">
          {([["new", "New task"], ["idle", "In session"], ["busy", "Running"]] as const).map(([id, name]) =>
            <Button key={id} size="sm" variant="ghost" aria-pressed={state === id} onClick={() => setState(id)}>{name}</Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon-sm" variant="ghost" aria-label="More task states" aria-pressed={!!extra}><Ellipsis /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="end" className="w-40">
              {moreStates.map(([id, name]) => (
                <DropdownMenuItem key={id} onSelect={() => setState(id)}>{name}</DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div role="group" aria-label="Preview width" className="lab-group">
          {([ [360, PanelLeft], [560, Columns2], [800, Maximize2] ] as const).map(([size, Icon]) =>
            <Button key={size} size="sm" variant="ghost" aria-pressed={width === size} onClick={() => setWidth(size)}>
              <Icon />{size}
            </Button>
          )}
        </div>
        <div className="flex items-center">
          <Button size="sm" variant="ghost" disabled={state === "archived"} onClick={sample}><TextCursorInput />Add sample</Button>
          <Button size="icon-sm" variant="ghost" aria-label="Clear draft" onClick={() => {
            writeDraft(draftKey, "");
            clearAttachments(draftKey);
            clearAnnotations(draftKey);
            focusComposerEnd();
          }}><Trash2 /></Button>
        </div>
        <p className="w-full text-center">Sends and dictation are simulated.</p>
      </footer>
    </main>
  );
}

function sample() {
  appendToDraft(draftKey, "Review @src/App.tsx and check the sidebar spacing against the design notes.");
  restoreAttachments(draftKey, [{
    path: "/demo/DESIGN.md", name: "DESIGN.md", size: 1624, mimeType: "text/markdown", isImage: false, preview: null,
  }]);
  restoreAnnotations(draftKey, [{
    id: "sidebar", note: "Align the sidebar with the toolbar.", url: location.href, title: "Carbon",
    target: { kind: "region" }, rect: { x: 0, y: 0, width: 240, height: 70 },
    imagePath: null, crop: null, preparing: false,
  }]);
  focusComposerEnd();
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <TooltipProvider><Demo /></TooltipProvider>,
);
