import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import FirstLaunch from "@/components/onboarding/FirstLaunch";
import WorkspaceDialog from "@/components/cloud/WorkspaceDialog";
import { SharedAutomations } from "@/components/cloud/SharedAutomations";
import { SharedItems } from "@/components/cloud/SharedItems";
import ProfileMenu from "@/components/profile/ProfileMenu";
import { AccountSettings } from "@/components/settings/CloudPreferences";
import { ProviderSettings } from "@/components/cloud/Connections";
import WorkspaceSettings from "@/components/settings/WorkspaceSettings";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { cloudDialog, useCloudAccount, openCloudSettings } from "@/lib/workspaceCloud";
import "../App.css";
import "@/components/settings/settings.css";

const sections = ["General", "Members", "Projects", "Machines", "Issues", "Activity", "Reviews", "Usage", "Billing"] as const;
function Demo() {
  const [section, setSection] = useState<typeof sections[number] | "My account" | "Accounts">("My account");
  const { w, overview, ready, plan } = useCloudAccount();
  useEffect(() => openCloudSettings.subscribe(tab => setSection(tab === "accounts" ? "Accounts" : tab === "cloudAccount" ? "My account" : "Projects")), []);
  return <TooltipProvider><main className="h-dvh overflow-y-auto bg-background text-foreground">
    <div className="settings-page">
      <div className="mb-6 flex flex-wrap items-center gap-2">
        <ProfileMenu profile={{ name: overview?.user.name ?? "Local", avatar: null }} onProfile={() => {}} onSettings={() => setSection("My account")} />
        <Button onClick={() => setSection("My account")}>My account</Button>
        {plan && <Button onClick={() => setSection("Accounts")}>Accounts</Button>}
        {plan && <Button onClick={() => ready ? cloudDialog.emit({}) : setSection("Accounts")}>Open Carbon Cloud</Button>}
        <SharedItems collection="folder" /><SharedItems collection="space" /><SharedItems collection="issue" /><SharedAutomations />
      </div>
      {w && plan && <>
        <nav className="mb-6 flex flex-wrap gap-1">
          {sections.filter(s => s !== "Activity" || w.admin).map(s => <Button variant={s === section ? "secondary" : "ghost"} size="sm" key={s} onClick={() => setSection(s)}>{s}</Button>)}
        </nav>
      </>}
      {section === "My account" || !plan ? <AccountSettings /> : section === "Accounts" ? <ProviderSettings /> :
        <WorkspaceSettings key={section} section={section} />}
    </div>
    <WorkspaceDialog />
  </main></TooltipProvider>;
}

createRoot(document.getElementById("root")!).render(<FirstLaunch><Demo /></FirstLaunch>);
