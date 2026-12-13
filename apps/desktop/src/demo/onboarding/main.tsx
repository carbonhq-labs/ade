import { mockIPC } from "@tauri-apps/api/mocks";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setMode, setTheme } from "@/hooks/useTheme";
import Onboarding from "./Onboarding";
import "../../App.css";

mockIPC(() => [], { shouldMockEvents: true });
setTheme("default");
setMode("dark");
createRoot(document.getElementById("root")!).render(<TooltipProvider><Onboarding /></TooltipProvider>);
