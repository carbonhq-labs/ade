import { createRoot } from "react-dom/client";
import { useEffect } from "react";
import WorkspaceDialog from "@/components/cloud/WorkspaceDialog";
import { Button } from "@/components/ui/button";
import { cloudDialog } from "@/lib/workspaceCloud";
import "../App.css";

function Demo() {
  useEffect(() => cloudDialog.emit({}), []);
  return <main className="grid h-dvh place-items-center bg-background text-foreground">
    <Button onClick={() => cloudDialog.emit({})}>Open Carbon Cloud</Button>
    <WorkspaceDialog />
  </main>;
}

createRoot(document.getElementById("root")!).render(<Demo />);
