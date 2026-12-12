import { useCallback, useEffect, useRef, useState } from "react";

import { canvasKey, type CanvasFile } from "@/lib/canvasFile";
import { listenForCanvasActivity } from "@/lib/canvasActivity";
import { flushCanvasDocument, relocateCanvasDocument } from "@/components/canvases/useCanvasDocument";
import { moveCanvasChat } from "@/lib/canvasChat";
import { projectLabel } from "@/lib/servers";
import { invoke, listen, qualify } from "@/lib/transport";
import type { Project } from "@/types/events";

export { canvasKey, type CanvasFile } from "@/lib/canvasFile";
export type CanvasLocation = { project: string; folder: string; archived: boolean };
export const canvasRoot: CanvasLocation = { project: "", folder: "", archived: false };
type Entry = Omit<CanvasFile, "project"> & { modified: number; archived: boolean };
type Inventory = { folders: string[]; canvases: Entry[] };
export type CanvasAction =
  | { kind: "create"; folder: string }
  | { kind: "folder"; folder: string; name: string }
  | { kind: "removeFolder"; folder: string }
  | { kind: "archive"; folder: string; name: string }
  | { kind: "restore"; folder: string; name: string }
  | { kind: "move"; folder: string; name: string; destination: string }
  | { kind: "rename"; folder: string; name: string; to: string };

export function useCanvasLibrary(projects: Project[], visible: boolean) {
  const [location, setLocation] = useState(canvasRoot);
  const scope = !location.project || projects.some((p) => p.path === location.project) ? location : canvasRoot;
  const [libraries, setLibraries] = useState<Record<string, Inventory>>({});
  const [errors, setErrors] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [tabs, setTabs] = useState<CanvasFile[]>([]);
  const [selection, select] = useState<string | null>(null);
  const [serial, setSerial] = useState(0);
  const refresh = useCallback(() => setSerial((n) => n + 1), []);
  const writing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [renameError, setRenameError] = useState("");

  /** Point the open tab, its chat and its loaded document at a canvas's new place. */
  const follow = useCallback((from: CanvasFile, to: CanvasFile) => {
    const old = canvasKey(from);
    relocateCanvasDocument(from, to, false);
    moveCanvasChat(old, canvasKey(to));
    setTabs((prev) => prev.map((tab) => (canvasKey(tab) === old ? to : tab)));
    select((prev) => (prev === old ? canvasKey(to) : prev));
  }, []);

  useEffect(() => {
    const off = listenForCanvasActivity();
    return () => { void off.then(remove => remove()); };
  }, []);

  useEffect(() => {
    type Command = {group: "move"; args: {destination: string}} | {group: "rename"; args: {name: string}} | {group: string; args?: undefined};
    const off = listen<{project: string; folder: string; canvas: string | null; command?: Command}>("canvas_changed", ({payload, server}) => {
      const file = {project: qualify(payload.project, server), folder: payload.folder, name: payload.canvas ?? ""};
      const command = payload.command;
      if (command?.group === "move" && command.args) {
        follow(file, {...file, folder: command.args.destination});
      } else if (command?.group === "rename" && command.args) {
        follow(file, {...file, name: command.args.name});
      } else if (payload.command?.group === "archive" || payload.command?.group === "restore") {
        const archive = payload.command.group === "archive";
        relocateCanvasDocument(file, file, archive, !archive);
      }
      refresh();
    });
    return () => { void off.then(remove => remove()); };
  }, [refresh, follow]);

  useEffect(() => {
    type Path = Omit<CanvasFile, "project">;
    type FolderRemoved = {
      project: string;
      folder: string;
      removal: {
        parent: string;
        renamedFolders: Record<string, string>;
        canvases: { from: Path; to: Path }[];
      };
    };
    const off = listen<FolderRemoved>("canvas_folder_removed", ({ payload, server }) => {
      const project = qualify(payload.project, server);
      const { folder, removal } = payload;
      for (const { from, to } of removal.canvases) {
        follow({ ...from, project }, { ...to, project });
      }
      setLocation((current) => {
        if (current.project !== project || current.archived) return current;
        if (current.folder === folder) return { ...current, folder: removal.parent };
        const prefix = folder + "/";
        if (!current.folder.startsWith(prefix)) return current;
        const [child, ...rest] = current.folder.slice(prefix.length).split("/");
        const name = Object.hasOwn(removal.renamedFolders, child) ? removal.renamedFolders[child] : child;
        return { ...current, folder: [removal.parent, name, ...rest].filter(Boolean).join("/") };
      });
      refresh();
    });
    return () => { void off.then(remove => remove()); };
  }, [refresh, follow]);

  useEffect(() => {
    if (!visible) return;
    let current = true;
    setLoading(true);
    const read = (p: Project) => invoke<Inventory>("canvas_library", { projectPath: p.path });
    Promise.allSettled(projects.map(read)).then((results) => {
      if (!current) return;
      const next: Record<string, Inventory> = {};
      const failures: string[] = [];
      results.forEach((result, i) => {
        const project = projects[i];
        if (result.status === "fulfilled") next[project.path] = result.value;
        else failures.push(`${projectLabel(project)}: ${String(result.reason)}`);
      });
      setLibraries(next);
      setErrors(failures);
      setLoading(false);
      setTabs((open) =>
        open.filter(
          (tab) =>
            !next[tab.project] ||
            next[tab.project].canvases.some(
              (item) => !item.archived && item.folder === tab.folder && item.name === tab.name,
            ),
        ),
      );
    });
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      window.removeEventListener("focus", refresh);
    };
  }, [projects, visible, serial, refresh]);

  const open = (file: CanvasFile) => {
    setRenameError("");
    const key = canvasKey(file);
    setTabs((prev) => (prev.some((tab) => canvasKey(tab) === key) ? prev : [...prev, file]));
    select(key);
  };
  const close = (key: string) => {
    setTabs((prev) => prev.filter((tab) => canvasKey(tab) !== key));
    select((prev) => (prev === key ? null : prev));
  };
  const change = async (project: string, action: CanvasAction) => {
    if (writing.current) return false;
    writing.current = true;
    setBusy(true);
    try {
      if (action.kind === "removeFolder") {
        const affected = tabs.filter((tab) =>
          tab.project === project && (tab.folder === action.folder || tab.folder.startsWith(action.folder + "/")),
        );
        await Promise.all(affected.map(flushCanvasDocument));
        await invoke("remove_canvas_folder", { projectPath: project, folder: action.folder });
        return true;
      }
      const name = await invoke<string>("change_canvas_library", { projectPath: project, action });
      if (action.kind === "create") open({ project, folder: action.folder, name });
      const file = { project, folder: action.folder, name };
      if (action.kind === "restore") relocateCanvasDocument(file, file, false, true);
      if (action.kind === "archive") {
        relocateCanvasDocument(file, file, true);
        close(canvasKey(file));
      }
      if (action.kind === "move") follow(file, { project, folder: action.destination, name });
      if (action.kind === "rename" && name !== action.name) follow({ ...file, name: action.name }, file);
      refresh();
      return true;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };
  /** Rename from a tab or the editor, where no dialog is open to show a refusal. */
  const rename = async (file: CanvasFile, to: string) => {
    setRenameError("");
    try {
      const done = await change(file.project, { kind: "rename", folder: file.folder, name: file.name, to });
      // `change` answers false only while another library change holds the lock.
      if (!done) setRenameError("Another canvas change is still running. Try renaming again.");
      return done;
    } catch (err) {
      setRenameError(String(err));
      return false;
    }
  };
  const pick = (key: string | null) => {
    setRenameError("");
    select(key);
  };
  const visibleTabs = tabs.filter((tab) => projects.some((p) => p.path === tab.project));
  const active = visibleTabs.find((tab) => canvasKey(tab) === selection);
  return { scope, setLocation, libraries, errors, loading, busy, refresh, tabs: visibleTabs, active, select: pick, open, close, change, rename, renameError, clearRenameError: () => setRenameError("") };
}
