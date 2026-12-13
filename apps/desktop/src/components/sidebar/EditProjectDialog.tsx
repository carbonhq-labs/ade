import { useEffect, useState } from "react";
import { open as openFolder } from "@tauri-apps/plugin-dialog";
import { Folder, FolderPlus, X } from "lucide-react";
import ProfileAppearancePicker from "@/components/settings/ProfileAppearancePicker";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { basename } from "@/lib/format";
import { projectAppearance, projectMark, type ProjectAppearance, type ProjectMark } from "@/lib/projectAppearance";
import { projectFolders, shortFolder } from "@/lib/projectFolders";
import { serverName } from "@/lib/servers";
import { LOCAL, qualify, readablePath, serverOfPath, splitPath } from "@/lib/transport";
import { cn } from "@/lib/utils";
import { machinesOf, relativeFolder, resolveFolder, type MachineProject } from "@/lib/projectMachines";

export type ProjectEdit = ProjectMark & {
  name: string;
  replaceAppearance: boolean;
  /// Primary first.
  folders: string[];
};

/// Edits a project's mark, name and source folders. The first folder is the
/// primary: where the agent runs and where it finds its instructions. The rest
/// are handed to the agent as extra folders where the harness allows it.
///
/// Nothing is written until Save, so Cancel and Escape leave the project as it
/// was. A refused save keeps the dialog open with the reason under the list.
export default function EditProjectDialog({
  project,
  onOpenChange,
  onSave,
  onRemove,
}: {
  /// `null` keeps the dialog closed.
  project: MachineProject | null;
  onOpenChange: (open: boolean) => void;
  onSave: (path: string, edit: ProjectEdit) => Promise<void>;
  onRemove: (path: string) => void;
}) {
  const [name, setName] = useState("");
  const [appearance, setAppearance] = useState<ProjectAppearance>(projectAppearance({ icon: null, color: null }));
  const [folders, setFolders] = useState<string[]>([]);
  const [typing, setTyping] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);

  // Reset on every open, so a cancelled edit never comes back half made.
  useEffect(() => {
    if (!project) return;
    setName(project.name);
    setAppearance(projectAppearance(project));
    setFolders(projectFolders(project));
    setTyping(null);
    setError(null);
    setSaving(false);
    setRemoving(false);
  }, [project]);

  if (!project) return null;
  const server = serverOfPath(project.path);

  const count = machinesOf(project).length;
  const shared = count > 1;
  const add = (path: string) => {
    let folder = qualify(path.trim(), server);
    if (shared) {
      if (/^(~|[/\\]|[a-z]+:)/i.test(path.trim())) return setError("Enter a relative path, such as ../docs.");
      try {
        folder = resolveFolder(project.path, path.trim());
      } catch (error) {
        return setError(String(error));
      }
    }
    if (!folder) return;
    setFolders((list) => (list.includes(folder) ? list : [...list, folder]));
    setError(null);
  };

  // A remote server's folders cannot be picked from this Mac's file dialog,
  // so they are typed, the way the attach dialog takes a server path.
  const addFolder = async () => {
    if (shared || server !== LOCAL) {
      setTyping("");
      return;
    }
    const picked = await openFolder({ directory: true, multiple: false });
    if (typeof picked === "string") add(picked);
  };

  const save = async () => {
    if (saving || !folders.length) return;
    setSaving(true);
    setError(null);
    try {
      const mark = projectMark(appearance);
      const original = projectMark(projectAppearance(project));
      const replaceAppearance = mark.icon !== original.icon || mark.color !== original.color;
      await onSave(project.path, { name: name.trim(), ...mark, folders, replaceAppearance });
      onOpenChange(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const row = "flex min-h-11 items-center gap-3 px-3";

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-w-120 gap-5" onClick={(e) => e.stopPropagation()}>
        <DialogTitle className="text-base">Edit project</DialogTitle>

        <div className="flex min-w-0 items-center gap-1 rounded-lg border border-border pl-1 focus-within:ring-2 focus-within:ring-ring/50">
          <ProfileAppearancePicker
            value={appearance}
            label="Change project icon"
            subject="Project"
            onChange={setAppearance}
          />
          <div className="h-6 w-px bg-border" />
          <Input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) void save();
            }}
            placeholder={basename(splitPath(folders[0] ?? project.path).path)}
            aria-label="Project name"
            className="border-0 bg-transparent shadow-none focus-visible:ring-0 dark:bg-transparent"
          />
        </div>

        <div className="flex min-w-0 flex-col gap-2">
          <span className="text-ui text-muted-foreground">Source folders</span>
          {shared && <p className="text-xs text-muted-foreground">
            Paths are relative to each machine’s project folder. Saving updates all {count} machines.
          </p>}
          <div className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
            {folders.map((folder, i) => (
              <div key={folder} className={cn(row, "group/folder")} title={readablePath(folder)}>
                <Folder className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <span className="min-w-0 flex-1 truncate text-ui">
                  {serverOfPath(folder) !== server
                    ? <span className="text-destructive">{serverName(serverOfPath(folder))} · {readablePath(folder)}</span>
                    : shared && folder !== project.path ? relativeFolder(project.path, folder) : basename(readablePath(folder))}
                  {!shared && <span className="ml-2 text-muted-foreground/60">{shortFolder(readablePath(folder))}</span>}
                </span>
                {i === 0 ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="shrink-0 rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
                        Primary
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="top" className="max-w-64 text-center">
                      New chats run here, and the agent reads this folder's CLAUDE.md or AGENTS.md
                    </TooltipContent>
                  </Tooltip>
                ) : (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="text-muted-foreground opacity-0 group-hover/folder:opacity-100 focus-visible:opacity-100"
                    onClick={() => setFolders((list) => [folder, ...list.filter((f) => f !== folder)])}
                  >
                    Make primary
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`Remove ${basename(readablePath(folder))}`}
                  disabled={folders.length === 1}
                  className="text-muted-foreground"
                  onClick={() => setFolders((list) => list.filter((f) => f !== folder))}
                >
                  <X />
                </Button>
              </div>
            ))}

            {typing !== null ? (
              <div className={row}>
                <FolderPlus className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <Input
                  autoFocus
                  value={typing}
                  onChange={(e) => setTyping(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing && typing.trim()) {
                      e.preventDefault();
                      add(typing);
                      setTyping(null);
                    } else if (e.key === "Escape") {
                      e.stopPropagation();
                      setTyping(null);
                    }
                  }}
                  onBlur={() => setTyping(null)}
                  placeholder={shared ? "Relative path, then Enter" : "Path on the server, then Enter"}
                  className="h-7 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
                />
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void addFolder()}
                className={cn(row, "w-full cursor-pointer text-left text-ui hover:bg-accent/50")}
              >
                <FolderPlus className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                Add folder
              </button>
            )}
          </div>
          {error && <p className="text-ui text-destructive">{error.replace(/^Error: /, "")}</p>}
        </div>

        <div className="flex items-center gap-2">
          {/* Two presses, the first arming it: the project's mark and folders
              go with it, though its chats stay. */}
          <Button
            variant="destructive"
            onClick={() => {
              if (!shared && !removing) return setRemoving(true);
              onRemove(project.path);
              onOpenChange(false);
            }}
            onBlur={() => setRemoving(false)}
          >
            {shared ? "Unlink machine…" : removing ? "Click again to remove" : "Remove project"}
          </Button>
          <div className="flex-1" />
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={saving || folders.length === 0}>
            Save
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
