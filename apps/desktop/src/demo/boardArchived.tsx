import { emit } from "@tauri-apps/api/event";
import { mockIPC } from "@tauri-apps/api/mocks";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import BoardRow from "@/components/settings/BoardSettings";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { BoardChannel, BoardOverview } from "@/lib/board/types";
import { LOCAL } from "@/lib/transport";
import "../App.css";

const DAY = 86_400_000;
const archive = (path: string, days: number): BoardChannel => ({
  path, shared: false, readers: [], unread: 0, followers: [],
  archived: { at: new Date(Date.now() - (30 - days) * DAY).toISOString(), purgeAt: new Date(Date.now() + days * DAY).toISOString() },
});
const live: BoardChannel = { path: "www/production", shared: false, readers: [], unread: 0, followers: [] };
let channels: BoardChannel[] = [];
const scenarios = {
  three: () => [live, archive("projects/web", 28), archive("ops/old-alerts", 1), archive("atoms/nova", 12)],
  none: () => [live],
};
channels = scenarios.three();
let failRestore = false;

mockIPC((command, args) => {
  if (command === "list_servers") return [];
  if (command === "local_server") return null;
  if (command !== "server_invoke" || !args || !("cmd" in args)) return;
  const path = (args.args as { path?: string } | undefined)?.path;
  const changed = () => void emit("board_changed", { server: LOCAL });
  switch (args.cmd) {
    case "board_status":
      return { on: true, url: null, channels: channels.filter((c) => !c.archived).length, following: 0, working: 0, tokens: [] };
    case "board_overview":
      return { state: "on", channels, counts: { inbox: 0, threads: 0, mentions: 0, tasks: 0 } } satisfies BoardOverview;
    case "board_channel_impact":
      return { channel: path, archived: null, atom: null, contents: { threads: 12, openTasks: 3, files: 4 }, followers: [], automations: [], routines: [],
        unfollowed: [], pausedAutomations: [], pausedRoutines: [] };
    case "board_restore_channel":
      if (failRestore) throw new Error("A channel already lives at this path.");
      channels = channels.map((c) => c.path === path ? { ...c, archived: undefined } : c);
      changed();
      return { unfollowed: path === "projects/web" ? [{ id: "nova", name: "Nova" }] : [], pausedAutomations: [], pausedRoutines: [] };
    case "board_delete_channel":
      channels = channels.filter((c) => c.path !== path);
      changed();
      return {};
  }
  throw new Error(`Unrecognized demo command ${String(args.cmd)}.`);
}, { shouldMockEvents: true });

function Demo() {
  const [log, setLog] = useState<string[]>([]);
  const [key, setKey] = useState(0);
  const reset = (pick: keyof typeof scenarios) => {
    channels = scenarios[pick]();
    setKey((k) => k + 1);
  };
  return (
    <main className="mx-auto grid max-w-2xl gap-4 p-6">
      <DemoThemeBar />
      <div className="flex flex-wrap gap-2 text-ui">
        <button type="button" className="underline" onClick={() => reset("three")}>Three archived</button>
        <button type="button" className="underline" onClick={() => reset("none")}>None archived</button>
        <label className="flex items-center gap-1">
          <input type="checkbox" onChange={(e) => { failRestore = e.target.checked; }} /> Restore fails
        </label>
      </div>
      <div className="rounded-lg border p-4">
        <BoardRow key={key} onOpenChannel={(path) => setLog((l) => [...l, `open ${path}`])} />
      </div>
      <pre className="text-xs text-muted-foreground">{log.join("\n")}</pre>
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<TooltipProvider><Demo /></TooltipProvider>);
