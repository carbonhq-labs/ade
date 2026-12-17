import { useThreadView } from "@/hooks/useThreadView";
import { ChatBubbleOvalLeftIcon } from "@heroicons/react/16/solid";
import { useState, type ReactNode } from "react";

import AppShell from "@/components/layout/AppShell";
import NavButtons from "@/components/layout/NavButtons";
import Rail, { RAIL_W } from "@/components/layout/Rail";
import TabStrip from "@/components/layout/TabStrip";
import { ItemTab } from "@/components/layout/ViewTabs";
import WindowToolbar from "@/components/layout/WindowToolbar";
import ProfileMenu from "@/components/profile/ProfileMenu";
import { CHAT_MIN, SIDEBAR_MIN, usePaneWidth, useViewportWidth } from "@/components/ResizeHandle";
import Sidebar, { SEARCH_INPUT_ID, SidebarToggle } from "@/components/Sidebar";
import { useHotkey } from "@/hooks/useHotkey";
import { focusComposerOnMount } from "@/lib/composerFocus";
import type { UserProfile } from "@/lib/userProfile";
import type { Project } from "@/types/events";
import Tour, { type Stop } from "@/components/onboarding/Tour";

const places = {
  Tasks: "home", Atoms: "atoms", Spaces: "spaces", Automations: "automations", Design: "design", Issues: "issues",
} as const;

export default function TaskLanding({ profile, project, changeProject, onRemove, onProfile, onSettings, children }: {
  profile: UserProfile;
  project: Project;
  changeProject: (project: Project) => void;
  onRemove: () => void;
  onProfile: () => void;
  onSettings: () => void;
  children: ReactNode;
}) {
  const narrow = useViewportWidth() < RAIL_W + SIDEBAR_MIN + CHAT_MIN;
  const threads = useThreadView("Projects", "demo.projects");
  const [sidebar, setSidebar] = useState<boolean>();
  const open = sidebar ?? !narrow;
  const width = usePaneWidth("sidebar");
  const divider = open && width ? RAIL_W + width : 0;
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [list, setList] = useState<"active" | "drafts" | "settled">("active");
  const [preview, setPreview] = useState<Stop>("Tasks");
  const [home, setHome] = useState(true);

  function newTask() {
    setHome(true);
    setList("active");
    setSearch("");
    setSearchOpen(false);
    if (narrow) setSidebar(false);
    focusComposerOnMount();
  }

  function show(stop: Stop) {
    if (stop === "Tasks") return newTask();
    if (narrow) setSidebar(false);
    setPreview(stop);
    setHome(false);
  }

  const toggle = () => setSidebar(!open);
  useHotkey("sidebar.toggle", toggle);
  useHotkey("session.new", newTask);
  useHotkey("search", () => {
    setSidebar(true);
    setSearchOpen(true);
    document.querySelector<HTMLInputElement>(`#${SEARCH_INPUT_ID}`)?.select();
  });
  useHotkey("nav.back", newTask, { enabled: !home });
  useHotkey("nav.forward", () => show(preview), { enabled: home && preview !== "Tasks" });
  useHotkey("atoms.open", () => show("Atoms"));
  useHotkey("spaces.open", () => show("Spaces"));
  useHotkey("design.open", () => show("Design"));
  useHotkey("issues.open", () => show("Issues"));
  useHotkey("automations.open", () => show("Automations"));

  return (
    <AppShell centered sidebarMode={open ? "docked" : "hidden"}
      header={
        <WindowToolbar fullscreen>
          <div className="flex shrink-0 items-center">
            <NavButtons canBack={!home} canForward={home && preview !== "Tasks"} onBack={newTask} onForward={() => show(preview)} />
            <SidebarToggle expanded={open} onToggle={toggle} />
          </div>
          <span aria-hidden className="toolbar-divider h-4 w-px shrink-0 bg-hairline"
            style={divider ? { position: "absolute", left: divider } : undefined} />
          <TabStrip alignX={divider ? divider + 9 : 0}>
            <ItemTab label="New Task" active={home} onPick={newTask}
              icon={<ChatBubbleOvalLeftIcon className="size-3.5 text-muted-foreground" />} />
            {preview !== "Tasks" && <ItemTab label={preview} active={!home} icon={null}
              onPick={() => show(preview)} onClose={() => { setPreview("Tasks"); newTask(); }} />}
          </TabStrip>
        </WindowToolbar>
      }
      rail={<Rail place={home ? "home" : places[preview]} spaces onHome={newTask}
        onAtoms={() => show("Atoms")} onSpaces={() => show("Spaces")} onAutomations={() => show("Automations")}
        onDesign={() => show("Design")} onIssues={() => show("Issues")}
        footer={<ProfileMenu profile={profile} onProfile={onProfile} onSettings={onSettings} />} />}
      sidebar={<Sidebar threads={threads}
        collapsed={false} projects={[project]} space={null} profiles={[]} profileAppearances={{}} onProfileChange={() => {}}
        search={search} onSearchChange={setSearch} searchOpen={searchOpen} onSearchOpenChange={setSearchOpen}
        onNewSession={newTask} onNewSessionInProject={newTask} onRemoveProject={onRemove}
        onUpdateProject={async (_, edit) => changeProject({
          ...project, name: edit.name || project.name, path: edit.folders[0], folders: edit.folders.slice(1),
          ...(edit.replaceAppearance ? { icon: edit.icon, color: edit.color } : {}),
        })}
        onSetProjectPinned={(_, pinned) => changeProject({ ...project, pinned })} onMoveProject={() => {}}
        draftsShown={list === "drafts"} onToggleDrafts={() => setList(list === "drafts" ? "active" : "drafts")}
        archivedShown={list === "settled"} archivedRequested={list === "settled"}
        onToggleArchived={() => setList(list === "settled" ? "active" : "settled")}
        items={[]} groups={[]} drafts={[]} statusBySession={{}} askingSessions={new Set()} selectedSessionId={null}
        openDraftId={null} onOpenDraft={() => {}} onDeleteDraft={() => {}} prFor={() => undefined}
        onSelect={() => {}} onDropSession={() => {}} onSetFlags={async () => {}} onFork={async () => {}}
        onDelete={async () => {}} onDetach={async () => {}} onMarkUnread={() => {}} onArchiveChats={() => {}}
        updateStatus={null} updateManual="idle" />}
      footer={home ? children : <section className="px-4 text-center"><Tour name={preview} jump={show} /></section>}
    >
      {null}
    </AppShell>
  );
}
