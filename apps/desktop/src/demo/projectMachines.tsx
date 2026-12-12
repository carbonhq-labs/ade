import { createRoot } from "react-dom/client";
import { writeDraft } from "@/hooks/useDraft";
import ProjectMachinesDemo from "./projectMachines/ProjectMachinesDemo";
import "../App.css";

Object.assign(window, {
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    invoke: async (outer: string, args?: { cmd?: string }) => {
      const cmd = outer === "server_invoke" ? args?.cmd : outer;
      if (cmd?.startsWith("plugin:event|")) return 1;
      if (cmd === "search_files" || cmd === "list_servers" || cmd === "agent_availability") return [];
      return null;
    },
  },
});

writeDraft(null, "Run the desktop tests and summarize any failures.");
const root = document.getElementById("root");
if (root) createRoot(root).render(<ProjectMachinesDemo />);
