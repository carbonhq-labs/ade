import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { applyTheme, readStoredTheme } from "@/lib/theme";
import Island from "./Island";
import Capture from "./Capture";
import Ink from "./Ink";
import "@/App.css";
import "./style.css";

function theme() {
  const { name, mode } = readStoredTheme();
  applyTheme(name, mode);
}

theme();
window.addEventListener("storage", event => { if (event.key === "ade.theme" || event.key === "ade.mode") theme(); });
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", theme);
document.body.classList.add("windows-island-body");
const query = new URLSearchParams(location.search);
if (query.has("ink")) document.body.classList.add("windows-island-ink");
createRoot(document.getElementById("root")!).render(<TooltipProvider>{query.has("ink") ? <Ink /> : query.has("capture") ? <Capture /> : <Island />}</TooltipProvider>);
