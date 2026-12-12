import React from "react";
import ReactDOM from "react-dom/client";
import { CanvasEditor } from "@/components/canvases/sdk/CanvasEditor";
import { newLayer, type Layer } from "@/components/canvases/document";
import { withSizing } from "@/components/canvases/layoutModel";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import "../App.css";

const file = { project: "/Users/demo/carbon", folder: "", name: "React layers" };

function react(name: string, x: number, y: number, code: string, extra: Partial<Layer> = {}, parent: string | null = null) {
  return { ...newLayer("React", "page-1", parent, x, y), name, code, ...extra };
}

const counter = react("Counter · Tailwind", 40, 40, `import { useState } from "react";

export default function Counter() {
  const [count, setCount] = useState(0);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-gradient-to-br from-indigo-500 to-fuchsia-500 text-white">
      <p className="text-4xl font-bold tabular-nums">{count}</p>
      <button className="rounded-full bg-white/20 px-4 py-1.5 text-sm hover:bg-white/30" onClick={() => setCount(count + 1)}>
        Add one
      </button>
    </div>
  );
}
`);

const motion = react("Motion · npm", 400, 40, `import { motion } from "motion/react";

export default function Spinner() {
  return (
    <div className="grid h-full place-items-center bg-neutral-950">
      <motion.div
        className="size-16 rounded-2xl bg-emerald-400"
        animate={{ rotate: 360 }}
        transition={{ repeat: Infinity, duration: 2, ease: "linear" }}
        whileHover={{ scale: 1.2 }}
      />
    </div>
  );
}
`);

const hug = withSizing(withSizing(react("Hug · CSS string", 40, 520, `export default function Badge() {
  return <div className="badge">Hugs its content <span>new</span></div>;
}
`, { css: `.badge { padding: 14px 18px; font: 600 15px system-ui; background: #fef3c7; color: #78350f; border-radius: 12px; }
.badge span { margin-left: 6px; padding: 2px 8px; border-radius: 99px; background: #f59e0b; color: white; font-size: 12px; }` }), "width", "hug"), "height", "hug");

const picker = react("npm CSS import", 400, 620, `import { DayPicker } from "react-day-picker";
import "react-day-picker/style.css";

export default function Picker() {
  return <div className="h-full overflow-auto bg-white p-2 text-neutral-900"><DayPicker mode="single" /></div>;
}
`, { style: { ...newLayer("React", "page-1", null, 0, 0).style, width: "340px", height: "360px" } });

const syntax = react("Compile error", 40, 280, `export default function Broken() {
  return <div>missing a close tag;
}
`);

const crash = react("Runtime crash", 400, 280, `export default function Crash() {
  const items = undefined as unknown as string[];
  return <ul>{items.map((i) => <li>{i}</li>)}</ul>;
}
`);

const probe = react("Sandbox probe", 40, 620, `function attempt(run: () => unknown) {
  try { return String(run()); } catch (e) { return "blocked (" + (e as Error).name + ")"; }
}

export default function Probe() {
  const rows = [
    ["origin", attempt(() => self.origin)],
    ["__TAURI_INTERNALS__", attempt(() => typeof (window as any).__TAURI_INTERNALS__)],
    ["parent.document", attempt(() => parent.document.title)],
    ["localStorage", attempt(() => localStorage.length)],
    ["document.cookie", attempt(() => document.cookie)],
  ];
  return (
    <table className="h-full w-full bg-white text-left font-mono text-xs text-neutral-900">
      <tbody>
        {rows.map(([k, v]) => <tr key={k} className="border-b"><td className="p-2 font-semibold">{k}</td><td className="p-2" data-probe={k}>{v}</td></tr>)}
      </tbody>
    </table>
  );
}
`, { style: { ...newLayer("React", "page-1", null, 0, 0).style, width: "320px", height: "230px" } });

const row = { ...newLayer("Frame", "page-1", null, 400, 520), name: "Auto layout" };
Object.assign(row.style, { display: "flex", flexDirection: "row", gap: "12px", padding: "16px", width: "fit-content", height: "fit-content" });
const chip = (label: string, color: string) =>
  withSizing(withSizing(react(label, 0, 0, `export default () => <span className="inline-block rounded-md px-3 py-2 text-sm font-medium text-white" style={{ background: "${color}" }}>${label}</span>;\n`, {}, row.id), "width", "hug"), "height", "hug");

let saved = JSON.stringify({
  version: 1,
  pages: [{ id: "page-1", name: "Page 1", background: "#282828" }],
  elements: [counter, motion, hug, picker, syntax, crash, probe, row, chip("First", "#2563eb"), chip("A longer chip", "#db2777"), chip("Third", "#059669")],
  tokens: [],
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
    if (cmd === "read_canvas_document") return saved;
    if (cmd === "save_canvas_document") {
      saved = String(args.content);
      return null;
    }
    if (cmd === "list_session_index_items" || cmd === "list_servers" || cmd === "search_files") return [];
    if (cmd.startsWith("plugin:event|")) return 1;
    throw new Error(`demo: nothing stubbed for ${cmd}`);
  },
};

function Demo() {
  return (
    <TooltipProvider>
      <div className="app-shell relative flex h-screen flex-col bg-background">
        <div className="flex min-h-0 flex-1">
          <CanvasEditor
            file={file}
            projects={[]}
            collapsed
            controlsOpen
            sidebarStyle={{ width: 240 }}
            resizeHandle={null}
            libraryError=""
          />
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
