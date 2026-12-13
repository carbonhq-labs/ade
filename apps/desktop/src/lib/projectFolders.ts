import { basename } from "@/lib/format";
import type { MachineProject } from "@/lib/projectMachines";
import type { Project } from "@/types/events";
import { relativePath } from "@/lib/paths";

/// The primary folder first, then the extra ones. `folders` is absent on a
/// project from a server older than multi-folder projects.
export function projectFolders(project: Project): string[] {
  return [project.path, ...(project.folders ?? [])];
}

/// Whether `path` is `folder` or inside it, on whole path segments, so
/// `/x/app` never claims `/x/app2`. Mirrors `extra_folders_in` in Rust.
export function within(path: string, folder: string): boolean {
  return relativePath(path, folder) !== null;
}

/// A folder as the hover card draws it: the home directory as `~`. Read off the
/// path's shape rather than asked of the OS, since a remote project's home is
/// the server's.
export function shortFolder(path: string): string {
  return path.replace(/^(\/Users|\/home)\/[^/]+(?=\/|$)/, "~")
    .replace(/^[a-z]:[\\/]Users[\\/][^\\/]+(?=[\\/]|$)/i, "~");
}

/// The project a session's path belongs to: the one holding the deepest
/// folder that contains it. Matching any folder, not only the primary, is what
/// keeps a session listed under its project after the primary changes. A
/// folder two projects share belongs to the one whose primary it is, so
/// borrowing another project's folder never takes its sessions; past that, to
/// the smaller project path, which is how `extra_folders_in` breaks it too.
export function projectOf(projects: MachineProject[], path: string): MachineProject | undefined {
  let best: MachineProject | undefined;
  let depth = -1;
  let primary = false;
  for (const project of projects) {
    const primaries = new Set((project.machines ?? [project]).map((m) => m.path));
    for (const folder of project.lookupFolders ?? projectFolders(project)) {
      const own = primaries.has(folder);
      const better = folder.length !== depth ? folder.length > depth
        : own !== primary ? own
        : best !== undefined && project.path < best.path;
      if (better && within(path, folder)) {
        best = project;
        depth = folder.length;
        primary = own;
      }
    }
  }
  return best;
}

/// What to call the project a path sits in: its name, renamed or not, or the
/// folder's own name where no attached project holds it.
export function projectNameOf(projects: Project[], path: string): string {
  return projectOf(projects, path)?.name ?? basename(path);
}
