import { basename } from "@/lib/format";
import { isWindowsPath, pathKey } from "@/lib/paths";
import { projectFolders } from "@/lib/projectFolders";
import { displayPath, LOCAL, qualify, serverOfPath } from "@/lib/transport";
import type { Project } from "@/types/events";

type Checkout = Project & { folderRoot?: string };
export type MachineProject = Checkout & {
  machines?: Checkout[];
  lookupFolders?: string[];
  preferredPath?: string;
};

export function machinesOf(project: MachineProject) {
  return project.machines ?? [project];
}

export function preferredPath(project: MachineProject) {
  return project.preferredPath ?? project.path;
}

export function groupFor(projects: MachineProject[], path: string | null) {
  return projects.find((project) => machinesOf(project).some((p) => p.path === path));
}

export function lastSelected(list: Project[]): Project | null {
  return list.reduce<Project | null>(
    (best, p) => (!best || p.lastSelected > best.lastSelected ? p : best),
    null,
  );
}

// Preserve the base of relative paths when a sibling becomes primary. Otherwise
// differently named checkouts appear as two new siblings on the next edit.
export function rootsAfterSave(roots: Record<string, string>, saved: { member: Checkout; path: string }[]) {
  const next = { ...roots };
  for (const { member, path } of saved) {
    delete next[member.path];
    const root = member.folderRoot ?? member.path;
    if (path !== root) next[path] = root;
  }
  return next;
}

function bucket<T>(items: T[], keyOf: (item: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...groups.values()];
}

const nameKey = (p: Project) => JSON.stringify([p.space, p.name]);

/// The `origin` a project's copies share, or null where none reports one.
export const remoteOf = (project: MachineProject) => machinesOf(project).find((p) => p.remote)?.remote ?? null;

/// Whether `a` and `b`, on different machines, would be drawn as one project.
export function sameProject(a: MachineProject, b: MachineProject): boolean {
  const [first, second] = [remoteOf(a), remoteOf(b)];
  return first && second ? first === second : nameKey(a) === nameKey(b);
}

/// Whether a checkout linked to `project` would still join it. A link takes the
/// project's name, so another project of that name and no remote to tell them
/// apart would leave the merge ambiguous.
export function canLinkTo(project: MachineProject, projects: MachineProject[]): boolean {
  return !projects.some((p) => p !== project && nameKey(p) === nameKey(project) && !(remoteOf(p) && remoteOf(project)));
}

const oneEach = (group: Project[]) => new Set(group.map((p) => serverOfPath(p.path))).size === group.length;

/// Which records are one project: equal `origin` remotes, whatever their names;
/// else today's [space, name] match. A record with no remote joins the one
/// remote group its name points at, so nothing merged by name before splits,
/// and two different remotes never meet through it.
function cluster(projects: Checkout[]): Project[][] {
  const groups = bucket(projects.filter((p) => p.remote), (p) => p.remote!)
    // Two clones of one repo on a machine: only the name can tell them apart.
    .flatMap((group) => oneEach(group) ? [group] : bucket(group, nameKey));
  const claims = new Map<Project[], Project[][]>();
  const alone: Project[][] = [];
  for (const loose of bucket(projects.filter((p) => !p.remote), nameKey)) {
    const named = groups.filter((group) => group.some((p) => nameKey(p) === nameKey(loose[0])));
    if (named.length === 1) claims.set(named[0], [...claims.get(named[0]) ?? [], loose]);
    else alone.push(loose);
  }
  for (const [group, list] of claims) {
    // Two names claiming one machine's seat leave it empty, whichever came first.
    const seats = list.flatMap((loose) => loose.map((p) => serverOfPath(p.path)));
    const contested = (p: Project) => seats.filter((s) => s === serverOfPath(p.path)).length > 1;
    const joining = list.filter((loose) => !loose.some(contested));
    for (const loose of list) {
      if (joining.includes(loose) && oneEach([...group, ...loose])) group.push(...loose);
      else alone.push(loose);
    }
  }
  return [...groups, ...alone];
}

/// The one group a Cloud task's checkout files its history under, if any: by
/// remote where both report one, else by name.
function taskGroup(task: Checkout, groups: Project[][]): Project[] | undefined {
  const joins = (group: Project[]) => {
    const remote = group.find((p) => p.remote)?.remote;
    return task.remote && remote ? task.remote === remote : group.some((p) => nameKey(p) === nameKey(task));
  };
  const found = groups.filter(joins);
  const named = found.length > 1 ? found.filter((group) => group.some((p) => p.name === task.name)) : found;
  return named.length === 1 ? named[0] : undefined;
}

/// Orders servers as the picker lists them: This Mac, then the rest by name.
export function byMachineName(a: string, b: string, nameOf: (server: string) => string): number {
  return a === b ? 0 : a === LOCAL ? -1 : b === LOCAL ? 1 : nameOf(a).localeCompare(nameOf(b)) || a.localeCompare(b);
}

// The grouped record is for navigation only. Its lookup roots span servers and
// must never be sent as one project's source folders.
export function groupProjects(
  projects: Checkout[], recent: string[] = [], roots: Record<string, string> = {},
  nameOf: (server: string) => string = (server) => server,
): MachineProject[] {
  // A task checkout contributes session history, never a destination for the next task.
  const isTask = (p: Project) => serverOfPath(p.path).startsWith("cloud-");
  const groups = cluster(projects.filter((p) => !isTask(p)));
  const tasks = projects.filter(isTask);
  const rank = new Map(recent.map((path, i) => [pathKey(path), i]));
  const rootOf = new Map(Object.entries(roots).map(([path, root]) => [pathKey(path), pathKey(root)]));
  const result = new Map<string, MachineProject>();
  for (const group of groups) {
    const history = tasks.filter((t) => taskGroup(t, groups) === group).map((t) => t.path);
    if (group.length === 1) {
      const [p] = group;
      result.set(p.path, history.length ? { ...p, lookupFolders: [...projectFolders(p), ...history] } : p);
      continue;
    }
    // Two checkouts on the same machine make the name ambiguous.
    if (!oneEach(group)) {
      for (const p of group) result.set(p.path, p);
      continue;
    }
    // A reconnect moves that server's records to the end of the merged list.
    // Keep the sidebar key, pin and edit root stable through that reorder.
    const machines = group.sort((a, b) => {
      const first = serverOfPath(a.path);
      const second = serverOfPath(b.path);
      return first === LOCAL ? -1 : second === LOCAL ? 1 : first.localeCompare(second);
    }).map((member) => {
      const root = rootOf.get(pathKey(member.path));
      const folder = root && member.folders?.find((f) => pathKey(f) === root);
      return folder ? { ...member, folderRoot: folder } : member;
    });
    const primary = machines[0];
    // The machine last used for this project, else This Mac or the first by name.
    // The key stays on the id order above, since a server's name can change.
    const byName = [...machines].sort((a, b) => byMachineName(serverOfPath(a.path), serverOfPath(b.path), nameOf));
    const preferred = byName.reduce((a, b) =>
      (rank.get(pathKey(b.path)) ?? Infinity) < (rank.get(pathKey(a.path)) ?? Infinity) ? b : a);
    result.set(primary.path, {
      ...primary, machines, preferredPath: preferred.path,
      lookupFolders: [...machines.flatMap(projectFolders), ...history],
    });
  }
  return projects.flatMap((p) => result.get(p.path) ?? []);
}

/// Keep the drive or UNC share outside the segments that ".." can remove.
function folderParts(key: string) {
  const path = displayPath(key);
  if (!isWindowsPath(path)) return { volume: "", parts: path.split("/").filter(Boolean) };
  const parts = path.split(/[\\/]+/).filter(Boolean);
  if (!path.startsWith("\\\\")) return { volume: parts.shift()!, parts };
  const extended = parts[0] === "?" || parts[0] === ".";
  const count = extended && parts[1]?.toUpperCase() === "UNC" ? 4 : 2;
  if (parts.length < count) throw Error("Use a complete network share path.");
  return { volume: "\\\\" + parts.splice(0, count).join("\\"), parts };
}

export function relativeFolder(root: string, folder: string) {
  const from = folderParts(root);
  const to = folderParts(folder);
  if (from.volume.toLowerCase() !== to.volume.toLowerCase()) throw Error("Use folders on the same drive or share.");
  const compare = (part: string) => from.volume ? part.toLowerCase() : part;
  let common = 0;
  while (common < from.parts.length && common < to.parts.length &&
    compare(from.parts[common]) === compare(to.parts[common])) common++;
  return [...from.parts.slice(common).map(() => ".."), ...to.parts.slice(common)].join("/") || ".";
}

export function resolveFolder(root: string, relative: string) {
  const { volume, parts } = folderParts(root);
  for (const part of relative.replaceAll("\\", "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) throw Error(`Cannot resolve ${relative} from ${displayPath(root)}.`);
      parts.pop();
    } else parts.push(part);
  }
  const path = volume ? volume + "\\" + parts.join("\\") : "/" + parts.join("/");
  return qualify(path, serverOfPath(root));
}

/// Translate one edit against the original roots, including a change of primary.
export function projectFoldersOn(source: MachineProject, target: Checkout, folders: string[]) {
  if (source.path === target.path && !source.machines) return folders;
  const foreign = folders.find((path) => serverOfPath(path) !== serverOfPath(source.path));
  if (foreign) throw Error(`Remove or replace ${displayPath(foreign)}. Its relative path cannot be shared across machines.`);
  if (source.path === target.path) return folders;
  const [from, to] = source.folderRoot && target.folderRoot
    ? [source.folderRoot, target.folderRoot]
    : [source.path, target.path];
  return folders.map((path) => resolveFolder(to, relativeFolder(from, path)));
}

export function sharedProject(project: MachineProject): MachineProject {
  if (!project.machines) return project;
  const [first, ...others] = project.machines;
  const folders = new Set(first.folders ?? []);
  for (const other of others) {
    for (const path of other.folders ?? []) {
      try {
        const [mapped] = projectFoldersOn(other, first, [path]);
        const [original] = projectFoldersOn(first, other, [mapped]);
        folders.add(original === path && mapped !== first.path ? mapped : path);
      } catch {
        // Keep a foreign path visible so the editor can remove it explicitly.
        folders.add(path);
      }
    }
  }
  return { ...project, folders: [...folders] };
}

export function editName(project: Project, name: string, folder: string) {
  return name.trim() || basename(displayPath(folder)) || project.name;
}
