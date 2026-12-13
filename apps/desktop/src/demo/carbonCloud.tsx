import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { writeDraft } from "@/hooks/useDraft";
import CloudDemo from "./carbonCloud/CloudDemo";
import "../App.css";

Object.assign(window, {
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  __TAURI_INTERNALS__: {
    transformCallback: () => 1,
    invoke: async (outer: string, args?: { cmd?: string }) => {
      const cmd = outer === "server_invoke" ? args?.cmd : outer;
      if (cmd?.startsWith("plugin:event|")) return 1;
      if (cmd === "search_files" || cmd === "list_servers") return [];
      return null;
    },
  },
});

writeDraft(null, "Run the test suite and fix any failing tests.");
createRoot(document.getElementById("root")!).render(<TooltipProvider><CloudDemo /></TooltipProvider>);
