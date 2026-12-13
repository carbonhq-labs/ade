import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Draft } from "@/hooks/useDrafts";
import type { Project, SessionIndexItem } from "@/types/events";
import { projectFolders, projectOf } from "./projectFolders";
import { byMachineName, canLinkTo, groupProjects, machinesOf, preferredPath, projectFoldersOn, relativeFolder, resolveFolder, rootsAfterSave, sameProject, sharedProject } from "./projectMachines";
import { linkProjectMachine, saveProjectMachines } from "./saveProjectMachines";
import { draftRuns, sessionGroups } from "./sessionGroups";
import { orderProjects } from "./space";
import { serverConnected } from "./servers";
import { invoke, qualify } from "./transport";

vi.mock("./servers", () => ({
  serverConnected: vi.fn(() => true),
  serverName: (id: string) => id,
}));
vi.mock("./transport", async (original) => ({
  ...await original<typeof import("./transport")>(),
  invoke: vi.fn(),
}));

const mac: Project = {
  path: "/Users/me/code/app", name: "App", folders: ["/Users/me/code/docs"], space: "Work",
  color: "blue", icon: "folder", pinned: false, lastSelected: "2026-01-02", remote: null,
};
const onBox = (path: string) => qualify(path, "dev");
const box = { ...mac, path: onBox("/srv/repo"), folders: [onBox("/srv/repo/tests")], lastSelected: "2026-01-01" };
const [group] = groupProjects([mac, box]);
const edit = { name: "Client", icon: "folder", color: "blue", replaceAppearance: false, folders: projectFolders(sharedProject(group)) };

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(serverConnected).mockReturnValue(true);
});

it("groups only unambiguous exact names in the same space", () => {
  const personal = { ...mac, space: "Personal", path: "/personal/app" };
  const lower = { ...box, name: "app", path: onBox("/srv/app") };
  const other = { ...mac, path: "/elsewhere/app" };
  expect(groupProjects([box, personal, mac, lower])).toEqual([personal, group, lower]);
  expect(groupProjects([mac, other, box])).toEqual([mac, other, box]);
  expect(machinesOf(group)).toEqual([mac, box]);
  expect(projectOf([group], onBox("/srv/repo/tests/unit"))).toBe(group);
  expect(projectOf([group], "/srv/repo")).toBeUndefined();
  expect(projectOf([group], onBox("/srv/repo2"))).toBeUndefined();
});

it("prefers the last machine used for this project over another project's pick or a newer selection", () => {
  expect(preferredPath(group)).toBe(mac.path);
  expect(preferredPath(groupProjects([mac, box], ["/other", box.path, mac.path])[0])).toBe(box.path);
  expect(preferredPath(groupProjects([mac], [box.path])[0])).toBe(mac.path);
});

it("interleaves tasks and drafts by recency without changing their destinations", () => {
  const tasks = [mac, box].map((p, i) => ({
    sessionId: String(i), projectPath: p.path, modified: "2026-01-0" + (i + 1),
  } as SessionIndexItem));
  const groups = sessionGroups(tasks, [group]);
  expect(groups).toHaveLength(1);
  expect(groups[0].rows.map((row) => row.item.projectPath)).toEqual([box.path, mac.path]);
  const drafts = tasks.map((t) => ({ projectPath: t.projectPath, created: t.modified } as Draft));
  expect(draftRuns(drafts, [group])).toEqual([{ project: group, drafts: [drafts[1], drafts[0]] }]);
});

it("combines linked folders once and projects primary changes relative to each physical root", () => {
  expect(edit.folders).toEqual([mac.path, "/Users/me/code/docs", mac.path + "/tests"]);
  expect(mac.folders).toEqual(["/Users/me/code/docs"]);
  expect(projectFoldersOn(mac, box, [edit.folders[2], mac.path, edit.folders[1]])).toEqual([
    onBox("/srv/repo/tests"), box.path, onBox("/srv/docs"),
  ]);
  expect(relativeFolder(box.path, onBox("/srv/docs"))).toBe("../docs");
  expect(resolveFolder(box.path, "../docs")).toBe(onBox("/srv/docs"));
  expect(() => resolveFolder(box.path, "../../../docs")).toThrow();
});

it("checks connectivity before any edit and restores the first machine if the second refuses", async () => {
  vi.mocked(serverConnected).mockImplementation((id) => id !== "dev");
  await expect(saveProjectMachines(group, edit)).rejects.toThrow("Connect dev");
  expect(invoke).not.toHaveBeenCalled();
  vi.mocked(serverConnected).mockReturnValue(true);
  vi.mocked(invoke).mockResolvedValueOnce([mac]).mockRejectedValueOnce("missing folder").mockResolvedValueOnce([mac]);
  await expect(saveProjectMachines(group, edit)).rejects.toThrow("missing folder");
  expect(invoke).toHaveBeenNthCalledWith(2, "update_project", expect.objectContaining({
    path: box.path, name: "Client", folders: [box.path, onBox("/srv/docs"), onBox("/srv/repo/tests")],
  }), "dev");
  expect(invoke).toHaveBeenNthCalledWith(3, "update_project", expect.objectContaining({
    path: mac.path, name: mac.name, folders: projectFolders(mac),
  }), "local");
});

it("links a fresh checkout with its own path, shared folders and the source space", async () => {
  const added = { ...box, space: null, name: "repo", folders: [] };
  vi.mocked(invoke).mockResolvedValueOnce([]).mockResolvedValueOnce([added]).mockResolvedValueOnce([box]);
  await expect(linkProjectMachine(mac, "dev", async () => [added])).resolves.toEqual([box]);
  expect(invoke).toHaveBeenNthCalledWith(2, "update_project", expect.objectContaining({
    name: mac.name, folders: [box.path, onBox("/srv/docs")],
  }), "dev");
  expect(invoke).toHaveBeenNthCalledWith(3, "set_project_space", { path: box.path, space: "Work" }, "dev");
});

it("never repurposes an existing project and detaches only a failed new link", async () => {
  const other = { ...box, name: "Other" };
  vi.mocked(invoke).mockResolvedValueOnce([other]);
  await expect(linkProjectMachine(mac, "dev", async () => [other])).rejects.toThrow("already attached");
  expect(invoke).toHaveBeenCalledTimes(1);
  vi.mocked(invoke).mockResolvedValueOnce([]).mockRejectedValueOnce("bad path");
  await expect(linkProjectMachine(mac, "dev", async () => [other])).rejects.toThrow("bad path");
  expect(invoke).toHaveBeenLastCalledWith("remove_project", { path: box.path }, "dev");
});

it("saves the same relative layout on every machine and keeps navigation paths out of the edit", async () => {
  expect(projectFolders(group)).toEqual(projectFolders(mac));
  const localNext = { ...mac, name: edit.name, path: edit.folders[2], folders: [mac.path] };
  const boxNext = { ...box, name: edit.name, path: onBox("/srv/repo/tests"), folders: [box.path] };
  vi.mocked(invoke).mockResolvedValueOnce([localNext]).mockResolvedValueOnce([boxNext]);
  const saved = await saveProjectMachines(group, { ...edit, folders: [localNext.path, mac.path] });
  expect(saved.map((entry) => entry.path)).toEqual([localNext.path, boxNext.path]);
  expect(invoke).toHaveBeenNthCalledWith(1, "update_project", expect.objectContaining({
    path: mac.path, folders: [localNext.path, mac.path],
  }), "local");
  expect(invoke).toHaveBeenNthCalledWith(2, "update_project", expect.objectContaining({
    path: box.path, folders: [boxNext.path, box.path],
  }), "dev");
  expect(sharedProject(groupProjects([localNext, boxNext])[0]).folders).toEqual([mac.path]);
});

it("keeps the same project key when a remote-only project reconnects in a different order", () => {
  const studio = { ...box, path: qualify("/code/app", "studio"), folders: [] };
  const [before] = groupProjects([box, studio], [studio.path]);
  const [after] = groupProjects([studio, box], [studio.path]);
  expect(after).toEqual(before);
  expect(preferredPath(after)).toBe(studio.path);
});

it("does not apply an edit to a machine that joined after the editor opened", async () => {
  await expect(saveProjectMachines(group, edit, mac)).rejects.toThrow("Reopen");
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps unmappable folders visible and lets the user explicitly remove them", async () => {
  const local = { ...mac, path: "/app", folders: [] };
  const remote = { ...box, folders: [onBox("/docs")] };
  const [combined] = groupProjects([local, remote]);
  const shown = sharedProject(combined);
  expect(shown.folders).toEqual(remote.folders);
  await expect(saveProjectMachines(combined, { ...edit, folders: projectFolders(shown) })).rejects.toThrow("Remove");
  expect(invoke).not.toHaveBeenCalled();
  vi.mocked(invoke).mockResolvedValueOnce([local]).mockResolvedValueOnce([{ ...remote, folders: [] }]);
  await expect(saveProjectMachines(combined, { ...edit, folders: [local.path] })).resolves.toHaveLength(2);
});

it("keeps differently named checkouts paired after promoting a sibling to primary", async () => {
  const local = { ...mac, path: "/Users/me/code/docs", folders: [mac.path] };
  const remote = { ...box, path: onBox("/srv/docs"), folders: [box.path] };
  vi.mocked(invoke).mockResolvedValueOnce([local]).mockResolvedValueOnce([remote]);
  const saved = await saveProjectMachines(group, { ...edit, folders: [local.path, mac.path] });
  const [reopened] = groupProjects([local, remote], [], rootsAfterSave({}, saved));
  expect(sharedProject(reopened).folders).toEqual([mac.path]);
  expect(projectFoldersOn(reopened, machinesOf(reopened)[1], [local.path, mac.path])).toEqual([remote.path, box.path]);
});

it("keeps the Windows machine and volume when sharing sibling folders", () => {
  const drive = onBox("C:\\Work\\Carbon");
  expect(relativeFolder(drive, onBox("c:\\work\\Docs"))).toBe("../Docs");
  expect(resolveFolder(drive, "../Docs")).toBe(onBox("C:\\Work\\Docs"));
  expect(resolveFolder(drive, "../..")).toBe(onBox("C:\\"));
  expect(() => relativeFolder(drive, onBox("D:\\Docs"))).toThrow();
  for (const share of ["\\\\host\\share", "\\\\?\\UNC\\host\\share"]) {
    const root = onBox(share + "\\Carbon");
    expect(resolveFolder(root, "../Docs")).toBe(onBox(share + "\\Docs"));
    expect(() => resolveFolder(root, "../../Docs")).toThrow();
    expect(() => relativeFolder(root, onBox("\\\\host\\other\\Docs"))).toThrow();
  }
});

describe("grouping by git remote", () => {
  const repo = "github.com/carbonhq-labs/ade";
  const on = (server: string, path: string, extra: Partial<Project> & { remote?: string | null } = {}) =>
    ({ ...mac, path: qualify(path, server), folders: [], space: null, name: "ade", remote: repo, ...extra });
  const here = on("local", "/Users/me/carbon/ade");
  const niisan = on("niisan", "C:\\Users\\Mengde\\carbon\\ade", { name: "ade-win" });
  const boat = on("boat", "/home/me/ade", { space: "Work" });

  it("merges equal remotes across machines whatever their names or spaces", () => {
    const [group] = groupProjects([boat, niisan, here]);
    expect(machinesOf(group)).toEqual([here, boat, niisan]);
    expect(group.path).toBe(here.path);
  });

  it("never merges different remotes, even with the same name", () => {
    const fork = on("niisan", "C:\\fork\\ade", { remote: "github.com/someone/ade" });
    expect(groupProjects([here, fork])).toEqual([here, fork]);
  });

  it("falls back to the name when either copy has no remote", () => {
    const old = on("niisan", "C:\\ade", { remote: null });
    expect(machinesOf(groupProjects([here, old])[0])).toEqual([here, old]);
    const notes = on("local", "/Users/me/notes", { name: "notes", remote: null });
    const notesBoat = on("boat", "/home/me/notes", { name: "notes", remote: undefined });
    expect(machinesOf(groupProjects([notes, notesBoat])[0])).toEqual([notes, notesBoat]);
  });

  it("does not let a remote-less copy bridge two remotes", () => {
    const fork = on("boat", "/home/me/fork/ade", { remote: "github.com/someone/ade" });
    const old = on("niisan", "C:\\ade", { remote: null });
    const grouped = groupProjects([here, fork, old]);
    expect(grouped).toHaveLength(3);
    expect(grouped.every((p) => !p.machines)).toBe(true);
  });

  it("keeps two checkouts on one machine apart, pairing them by name where it can", () => {
    const scratch = on("local", "/Users/me/scratch/ade", { name: "ade-scratch" });
    const sameSpace = { ...boat, space: null };
    const grouped = groupProjects([here, scratch, sameSpace]);
    expect(grouped.map((p) => machinesOf(p).length)).toEqual([2, 1]);
    expect(machinesOf(grouped[0])).toEqual([here, sameSpace]);
    const twin = on("local", "/Users/me/twin/ade");
    expect(groupProjects([here, twin, sameSpace]).every((p) => !p.machines)).toBe(true);
  });

  it("opens on the machine last used for the project, else This Mac, else the first by name", () => {
    expect(preferredPath(groupProjects([boat, niisan, here], [niisan.path])[0])).toBe(niisan.path);
    expect(preferredPath(groupProjects([boat, niisan, here], ["/elsewhere", boat.path, niisan.path])[0])).toBe(boat.path);
    // A newer selection elsewhere no longer outranks This Mac.
    const picked = { ...niisan, lastSelected: "2099-01-01" };
    expect(preferredPath(groupProjects([picked, here])[0])).toBe(here.path);
    // Last used on a machine that has since unlinked it.
    expect(preferredPath(groupProjects([niisan, here], [boat.path])[0])).toBe(here.path);
    expect(preferredPath(groupProjects([niisan, boat])[0])).toBe(boat.path);
    expect(preferredPath(groupProjects([niisan])[0])).toBe(niisan.path);
  });

  it("keeps an asleep machine's chats under the project, and its pick, whatever it answers", () => {
    vi.mocked(serverConnected).mockImplementation((id) => id !== "boat");
    const grouped = groupProjects([here, boat, niisan], [boat.path]);
    expect(preferredPath(grouped[0])).toBe(boat.path);
    const chats = [here, boat].map((p, i) => ({ sessionId: String(i), projectPath: p.path, cwd: p.path, modified: "2026-01-0" + (i + 1) } as SessionIndexItem));
    const groups = sessionGroups(chats, grouped);
    expect(groups).toHaveLength(1);
    expect(groups[0].rows.map((row) => row.item.sessionId)).toEqual(["1", "0"]);
  });

  it("keeps the key, pin and edit root on the primary through a reconnect", () => {
    const pinned = { ...here, pinned: true, folders: [here.path + "/docs"] };
    const roots = { [pinned.path]: pinned.path + "/docs" };
    const before = groupProjects([pinned, niisan, boat], [], roots)[0];
    const after = groupProjects([boat, niisan, pinned], [], roots)[0];
    for (const group of [before, after]) {
      expect(group.path).toBe(here.path);
      expect(group.pinned).toBe(true);
      expect(machinesOf(group)[0].folderRoot).toBe(here.path + "/docs");
    }
    // A remote-only project keys on its first machine by name, whichever answers first.
    expect(groupProjects([niisan, boat])[0].path).toBe(groupProjects([boat, niisan])[0].path);
  });

  it("finds a chat logged with \\\\?\\ under a project its server now reports without it", () => {
    const fixed = on("niisan", "C:\\Users\\Mengde\\carbon\\ade");
    const cwd = qualify("\\\\?\\C:\\Users\\Mengde\\carbon\\ade\\apps", "niisan");
    expect(projectOf(groupProjects([here, fixed]), cwd)?.path).toBe(here.path);
  });

  it("links only where the result would join, and refuses a checkout of another repository", async () => {
    const site = on("local", "/Users/me/site", { name: "site", remote: "github.com/a/site" });
    const fork = on("niisan", "C:\\site", { name: "site", remote: "github.com/b/site" });
    const loose = on("niisan", "C:\\site2", { name: "site", remote: null });
    expect(sameProject(site, fork)).toBe(false);
    expect(canLinkTo(site, [site, fork])).toBe(true);
    expect(canLinkTo(site, [site, loose])).toBe(false);
    const added = on("dev", "/srv/site", { name: "site", remote: "github.com/b/site", lastSelected: "2099-01-01" });
    vi.mocked(invoke).mockResolvedValueOnce([]).mockResolvedValueOnce(undefined);
    await expect(linkProjectMachine(site, "dev", async () => [added]))
      .rejects.toThrow("origin is github.com/b/site, not github.com/a/site");
    expect(invoke).toHaveBeenLastCalledWith("remove_project", { path: added.path }, "dev");
  });

  it("writes name, look and folders to every machine and leaves pin and space per machine", async () => {
    const pinned = { ...here, pinned: true };
    const [group] = groupProjects([pinned, niisan, boat]);
    const folders = projectFolders(sharedProject(group));
    vi.mocked(invoke).mockImplementation(async (_cmd, args) => [{ ...here, ...(args as object), path: (args as { folders: string[] }).folders[0] }]);
    await saveProjectMachines(group, { name: "Carbon", icon: "code", color: "red", replaceAppearance: true, folders });
    const calls = vi.mocked(invoke).mock.calls;
    expect(calls.map(([cmd, , server]) => [cmd, server])).toEqual([["update_project", "local"], ["update_project", "boat"], ["update_project", "niisan"]]);
    for (const [, args] of calls) {
      expect(args).toMatchObject({ name: "Carbon", icon: "code", color: "red" });
      expect(args).not.toHaveProperty("pinned");
      expect(args).not.toHaveProperty("space");
    }
  });

  it("files a Cloud task under the one project its remote, else its name, points at", () => {
    const site = on("local", "/Users/me/site", { name: "site", remote: "github.com/a/site" });
    const loose = on("boat", "/home/me/site", { name: "site", remote: null });
    const fork = on("niisan", "C:\\site", { name: "site", remote: "github.com/b/site" });
    const task = (remote: string | null) => on("cloud-1", "/home/user/task", { name: "site", remote });
    const lookup = (list: Project[]) => groupProjects(list).map((p) => p.lookupFolders ?? []);
    // A different repository never joins through the remote-less copy.
    expect(lookup([site, loose, task("github.com/b/site")]).flat()).not.toContain(task(null).path);
    expect(lookup([site, loose, task("github.com/a/site")])[0]).toContain(task(null).path);
    // A remote-less task between two remotes of one name joins neither.
    expect(lookup([site, fork, task(null)]).flat()).not.toContain(task(null).path);
  });

  it("joins remote-less copies whatever order they arrive in, and none that contest a machine", () => {
    const named = on("boat", "/home/me/carbon", { name: "carbon" });
    const ade = on("niisan", "C:\\ade", { remote: null });
    const carbon = on("niisan", "C:\\carbon", { name: "carbon", remote: null });
    for (const list of [[here, named, ade, carbon], [carbon, ade, named, here]]) {
      const grouped = groupProjects(list);
      expect(grouped.find((p) => p.machines)?.machines).toEqual([here, named]);
      expect(grouped.filter((p) => !p.machines).map((p) => p.path).sort()).toEqual([ade.path, carbon.path].sort());
    }
  });

  it("falls back to the first machine by name, not by server id", () => {
    const names: Record<string, string> = { "a1": "zebra", "b2": "apple" };
    const zebra = on("a1", "/srv/ade"), apple = on("b2", "/srv/ade");
    const [group] = groupProjects([zebra, apple], [], {}, (id) => names[id]);
    expect(group.path).toBe(zebra.path);
    expect(preferredPath(group)).toBe(apple.path);
    expect(byMachineName("local", "b2", (id) => names[id])).toBeLessThan(0);
  });

  it("matches saved order, last-used machine and edit root across a server dropping \\\\?\\", () => {
    const old = (path: string) => qualify("\\\\?\\C:\\Users\\Mengde\\" + path, "niisan");
    const now = on("niisan", "C:\\Users\\Mengde\\ade", { folders: [qualify("C:\\Users\\Mengde\\docs", "niisan")] });
    const [group] = groupProjects([here, now], [old("ade")], { [old("ade")]: old("docs") });
    expect(preferredPath(group)).toBe(now.path);
    expect(machinesOf(group)[1].folderRoot).toBe(now.folders[0]);
    expect(orderProjects([here, now], [old("ade"), here.path])).toEqual([now, here]);
  });

  it("refuses a remote-less link another project of that name would share", async () => {
    const site = on("local", "/Users/me/site", { name: "site", remote: "github.com/a/site" });
    const fork = on("niisan", "C:\\site", { name: "site", remote: "github.com/b/site" });
    const added = on("dev", "/srv/site", { name: "site", remote: null, lastSelected: "2099-01-01" });
    vi.mocked(invoke).mockResolvedValueOnce([]).mockResolvedValueOnce(undefined);
    await expect(linkProjectMachine(site, "dev", async () => [added], [site, fork]))
      .rejects.toThrow("no origin remote");
    expect(invoke).toHaveBeenLastCalledWith("remove_project", { path: added.path }, "dev");
  });

  it("keeps the merged key when a machine reconnects or one is unlinked", () => {
    const key = groupProjects([here, niisan, boat])[0].path;
    expect(groupProjects([niisan, boat, here])[0].path).toBe(key);
    const left = groupProjects([niisan, boat]);
    expect(machinesOf(left[0])).toEqual([boat, niisan]);
  });
});

it("groups Cloud history without offering an old task as a new checkout", () => {
  const task = { ...mac, path: qualify("/home/user/carbon-task", "cloud-123"), folders: [] };
  const [project] = groupProjects([task, mac, box], [task.path]);
  expect(machinesOf(project)).toEqual([mac, box]);
  expect(preferredPath(project)).toBe(mac.path);
  expect(projectOf([project], task.path)).toBe(project);
  expect(groupProjects([task])).toEqual([]);
});
