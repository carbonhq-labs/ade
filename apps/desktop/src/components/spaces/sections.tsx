import { pathBasename } from "@/lib/paths";
import { Clapperboard, Columns3, FileText, Folder, Image, Presentation, Trash2, type LucideIcon } from "lucide-react";
import GoogleDriveIcon from "@/components/GoogleDriveIcon";
import LinearIcon from "@/components/LinearIcon";
import type { Section, SpaceTab } from "@/lib/spaceTabs";
import type { Project } from "@/types/events";

type Icon = LucideIcon | typeof LinearIcon;

/// The document kinds and connected sources in the Spaces sidebar.
export const SECTIONS: { id: Exclude<Section, "trash">; label: string; Icon: Icon }[] = [
  { id: "all", label: "All", Icon: Columns3 },
  { id: "pages", label: "Pages", Icon: FileText },
  { id: "slides", label: "Slides", Icon: Presentation },
  { id: "images", label: "Images", Icon: Image },
  { id: "videos", label: "Videos", Icon: Clapperboard },
  { id: "drive", label: "Google Drive", Icon: GoogleDriveIcon },
  { id: "linear", label: "Linear", Icon: LinearIcon },
];

export const COMING: Partial<Record<Section, { Icon: Icon; title: string; body: string }>> = {
  drive: { Icon: GoogleDriveIcon, title: "Google Drive is on the way", body: "Connect Drive to browse its documents and work on them with your agents." },
};

/// What a tab, and the list's own heading, are called: the Page it shows, else
/// the project narrowing it, else its section.
export function spaceTabTitle(tab: SpaceTab, projects: Project[]): string {
  if (tab.page) return tab.page.title || "Untitled";
  if (tab.video) return tab.video.title || "Video";
  const { section, project } = tab.view;
  if (project) return projects.find((p) => p.path === project)?.name ?? pathBasename(project) ?? project;
  return section === "trash" ? "Trash" : SECTIONS.find((s) => s.id === section)?.label ?? "All";
}

export function spaceTabIcon(tab: SpaceTab): Icon {
  if (tab.page) return tab.page.format === "opf" ? Presentation : FileText;
  if (tab.video) return Clapperboard;
  if (tab.view.project) return Folder;
  if (tab.view.section === "trash") return Trash2;
  return SECTIONS.find((s) => s.id === tab.view.section)?.Icon ?? Columns3;
}
