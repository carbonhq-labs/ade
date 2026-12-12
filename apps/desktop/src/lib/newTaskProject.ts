import { readAnnotations } from "@/hooks/useAnnotations";
import { attachmentKey, readAttachments } from "@/hooks/useAttachments";
import { readDraft } from "@/hooks/useDraft";
import { projectOf } from "./projectFolders";
import { preferredPath, type MachineProject } from "./projectMachines";

export function hasPendingTask(path: string | null) {
  const tray = attachmentKey(null, path);
  return !!readDraft(null) || readAttachments(tray).length > 0 || readAnnotations(tray).length > 0;
}

/// Navigating back to an unsent task must not move its text or leave its files behind.
export function newTaskProject(
  projects: MachineProject[], current: string | null, session: string | undefined, requested?: string,
) {
  if (!requested && hasPendingTask(current)) return current;
  const group = projectOf(projects, requested ?? session ?? current ?? "");
  return group ? preferredPath(group) : current;
}
