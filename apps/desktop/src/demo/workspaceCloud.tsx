import { createRoot } from "react-dom/client";
import { useState } from "react";
import { Onboarding } from "@/components/onboarding/FirstLaunch";
import WorkspaceDialog from "@/components/cloud/WorkspaceDialog";
import { SharedAutomations } from "@/components/cloud/SharedAutomations";
import { SharedItems } from "@/components/cloud/SharedItems";
import ProfileMenu from "@/components/profile/ProfileMenu";
import WorkspaceSettings from "@/components/settings/WorkspaceSettings";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { cloudDialog, useCloudAccount } from "@/lib/workspaceCloud";
import "../App.css";
import "@/components/settings/settings.css";

const sections = ["General", "Members", "Projects", "Machines", "Issues", "Activity", "Reviews", "Usage", "Billing"] as const;
function Demo() {
  const [finished, setFinished] = useState(false);
  const [section, setSection] = useState<typeof sections[number]>("General");
  const { w, overview } = useCloudAccount();
  if (!finished) return <Onboarding finish={() => setFinished(true)} />;
  return <TooltipProvider><main className="h-dvh overflow-y-auto bg-background text-foreground">
    <div className="settings-page">
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <ProfileMenu profile={{ name: overview?.user.name ?? "Local", avatar: null }} onProfile={() => {}} onSettings={() => setSection("General")} />
        <Button onClick={() => cloudDialog.emit({})}>Open Carbon Cloud</Button>
        <SharedItems collection="folder" /><SharedItems collection="space" /><SharedItems collection="issue" /><SharedAutomations />
      </div>
      {w && <>
        <nav className="mb-6 flex flex-wrap gap-1">
          {sections.filter(s => s !== "Activity" || w.admin).map(s => <Button variant={s === section ? "secondary" : "ghost"} size="sm" key={s} onClick={() => setSection(s)}>{s}</Button>)}
        </nav>
        <WorkspaceSettings key={section} section={section} />
      </>}
    </div>
    <WorkspaceDialog />
  </main></TooltipProvider>;
}

createRoot(document.getElementById("root")!).render(<Demo />);
