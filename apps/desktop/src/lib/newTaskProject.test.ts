import { afterEach, expect, it } from "vitest";
import { restoreAnnotations, type PendingAnnotation } from "@/hooks/useAnnotations";
import { attachmentKey, restoreAttachments } from "@/hooks/useAttachments";
import { writeDraft } from "@/hooks/useDraft";
import type { Attachment, Project } from "@/types/events";
import { newTaskProject } from "./newTaskProject";
import { groupProjects } from "./projectMachines";
import { qualify } from "./transport";

const local: Project = {
  path: "/app", name: "App", folders: [], lastSelected: "", pinned: false, icon: null, color: null, space: null, remote: null,
};
const box = qualify("/repo", "dev");
const projects = groupProjects([local, { ...local, path: box }, { ...local, name: "Other", path: "/other" }], [box]);
const tray = attachmentKey(null, box);
afterEach(() => {
  writeDraft(null, "");
  restoreAttachments(tray, []);
  restoreAnnotations(tray, []);
});

it("defaults a fresh task to the project's last machine", () => {
  expect(newTaskProject(projects, "/other", local.path)).toBe(box);
});

it("keeps the unsent prompt on its machine when returning from another chat", () => {
  writeDraft(null, "pending");
  expect(newTaskProject(projects, box, "/other")).toBe(box);
  expect(newTaskProject(projects, box, "/other", "/other")).toBe("/other");
});

it("preserves a file-only or annotation-only task", () => {
  restoreAttachments(tray, [{ path: "/file" } as Attachment]);
  expect(newTaskProject(projects, box, "/other")).toBe(box);
  restoreAttachments(tray, []);
  restoreAnnotations(tray, [{ id: "pin" } as PendingAnnotation]);
  expect(newTaskProject(projects, box, "/other")).toBe(box);
});
