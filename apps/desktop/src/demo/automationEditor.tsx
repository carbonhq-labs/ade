import { useState } from "react";
import ReactDOM from "react-dom/client";
import AutomationEditor from "@/components/automations/AutomationEditor";
import { cadence, type Automation, type Schedule, type Spec } from "@/components/automations/types";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { Harness, Project } from "@/types/events";
import "../App.css";

const PROJECTS = [{ path: "/Users/me/carbon", name: "carbon" }] as Project[];
const AGENTS: Harness[] = ["claude_code", "codex", "grok"];
const CLEANUP: Automation = {
  id: "demo",
  enabled: true,
  nextRun: new Date(Date.now() + 3 * 3600_000).toISOString(),
  spec: {
    name: "Clear build output",
    prompt: "Run `python3 apps/desktop/scripts/clean-build-output.py` from the project root and report the total.",
    project: "/Users/me/carbon",
    harness: "claude_code",
    model: "haiku",
    stance: "bypassPermissions",
    schedule: { frequency: "interval", every: 360, time: "00:00:00", timezone: "Europe/Paris", date: null, weekday: null },
  },
};

const log: string[] = [];
// The server answers previews; the demo only checks the interval range, which is the new rule.
function preview(schedule: Schedule) {
  if (schedule.frequency === "interval" && !((schedule.every ?? 0) >= 5 && (schedule.every ?? 0) <= 720))
    throw "Choose an interval from 5 minutes to 12 hours.";
  return new Date(Date.now() + (schedule.every ?? 60) * 60_000).toISOString();
}
Object.assign(window, {
  __TAURI_INTERNALS__: {
    invoke: async (command: string, args?: { cmd?: string; args?: Record<string, unknown> }) => {
      const cmd = command === "server_invoke" ? args?.cmd : command;
      const params = (command === "server_invoke" ? args?.args : args) as Record<string, unknown> | undefined;
      if (cmd === "board_status") return { on: false };
      if (cmd === "preview_automation") return preview(params!.schedule as Schedule);
      if (cmd === "list_models")
        return [
          { id: "opus", label: "Opus 5.5" },
          { id: "sonnet", label: "Sonnet 5.5" },
          { id: "haiku", label: "Haiku 5.5" },
        ];
      if (cmd === "save_automation") {
        log.push(JSON.stringify((params!.spec as Spec).schedule) + " · " + (params!.spec as Spec).stance);
        window.dispatchEvent(new Event("demo-saved"));
        return "demo";
      }
      return null;
    },
  },
});

function Demo() {
  const [open, setOpen] = useState<Automation | null | undefined>(CLEANUP);
  const [saved, setSaved] = useState<string[]>([]);
  return (
    <TooltipProvider>
      <main className="min-h-screen bg-background p-10 text-foreground">
        <h1 className="text-lg font-medium">Automation editor</h1>
        <p className="mt-2 max-w-lg text-sm text-muted-foreground">
          The editor with a repeating interval and a permission stance (CBN-211). Saves are logged below, not sent.
        </p>
        <p className="mt-4 text-sm">Row reads: {cadence(CLEANUP.spec.schedule)}</p>
        <div className="mt-6 flex gap-2">
          <Button size="sm" variant="secondary" onClick={() => setOpen(CLEANUP)}>Edit the cleanup</Button>
          <Button size="sm" variant="ghost" onClick={() => setOpen(null)}>New automation</Button>
        </div>
        <ul className="mt-6 grid gap-1 font-mono text-xs">
          {saved.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
        {open !== undefined && (
          <AutomationEditor
            viewsHost={null} alignX={0}
            automation={open}
            server="local"
            projects={PROJECTS}
            agents={AGENTS}
            onClose={() => setOpen(undefined)}
            onSaved={() => {
              setSaved([...log]);
              setOpen(undefined);
            }}
          />
        )}
        <DemoThemeBar />
      </main>
    </TooltipProvider>
  );
}

ReactDOM.createRoot(document.getElementById("root")!).render(<Demo />);
