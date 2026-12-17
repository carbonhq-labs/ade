import { channel } from "./channel";
import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";

export type TaskOptions = { pinned?: boolean; folders?: string[]; sharedFolders?: string[]; tags?: string[] };

type RecordInfo = { folders: string[]; tags: string[] } & { pinned?: boolean };
export const organizationChanged = channel<void>();
export const THREAD_FOLDERS_KEY = "carbon.threads.folders";
const orgKey = "carbon.taskOrganization";
export function organization() {
  return readLocalStorage<Record<string, RecordInfo>>(orgKey, {});
}

export function organize(id: string, options: TaskOptions) {
  const folders = [...options.folders ?? [], ...options.sharedFolders ?? []];
  const tags = options.tags ?? [];
  if (!options.folders && !options.sharedFolders && !options.tags && options.pinned === undefined) return;
  writeLocalStorage(orgKey, { ...organization(), [id]: { folders, tags, pinned: options.pinned } });
  organizationChanged.emit();
}
