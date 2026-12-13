import { describe, expect, it } from "vitest";

import { projectOf, shortFolder } from "@/lib/projectFolders";
import { projectAppearance } from "@/lib/projectAppearance";
import type { Project } from "@/types/events";

const project = (path: string, folders?: string[]) => ({ path, folders }) as unknown as Project;

describe("projectOf", () => {
  const projects = [project("/x/carbon", ["/x/t3code", "/x/carbon/sub"]), project("/x/carbon/sub/inner")];

  it("matches any folder on whole path segments", () => {
    expect(projectOf(projects, "/x/t3code")?.path).toBe("/x/carbon");
    expect(projectOf(projects, "/x/carbon/.claude/worktrees/a")?.path).toBe("/x/carbon");
    expect(projectOf(projects, "/x/carbon2")).toBeUndefined();
  });

  it("takes the deepest folder where projects nest", () => {
    expect(projectOf(projects, "/x/carbon/sub/inner/deeper")?.path).toBe("/x/carbon/sub/inner");
    expect(projectOf(projects, "/x/carbon/sub")?.path).toBe("/x/carbon");
  });

  it("gives a shared folder to the project whose primary it is", () => {
    const owner = project("/x/a", ["/x/docs"]);
    const borrower = project("/x/b", ["/x/a"]);
    expect(projectOf([borrower, owner], "/x/a/src")).toBe(owner);
    expect(projectOf([owner, borrower], "/x/a")).toBe(owner);
    expect(projectOf([borrower, owner], "/x/b")).toBe(borrower);
  });

  it("gives a folder shared only as an extra to the smaller project path", () => {
    const first = project("/x/a", ["/x/shared"]);
    const second = project("/x/b", ["/x/shared"]);
    expect(projectOf([first, second], "/x/shared")).toBe(first);
    expect(projectOf([second, first], "/x/shared")).toBe(first);
  });

  it("reads a project from a server too old to send folders", () => {
    expect(projectOf([project("/a")], "/a/b")?.path).toBe("/a");
  });

  it("groups Windows sessions into their project across native separators", () => {
    const projects = [project(String.raw`C:\work\carbon`), project(String.raw`\\nas\share\app`)];
    expect(projectOf(projects, "c:/work/carbon/.claude/worktrees/task")).toBe(projects[0]);
    expect(projectOf(projects, String.raw`\\NAS\share\app\src`)).toBe(projects[1]);
    expect(projectOf(projects, String.raw`C:\work\carbon2`)).toBeUndefined();
  });
});

describe("shortFolder", () => {
  it("draws the home directory as ~", () => {
    expect(shortFolder("/Users/me/Projects/app")).toBe("~/Projects/app");
    expect(shortFolder("/home/me")).toBe("~");
    expect(shortFolder("/opt/app")).toBe("/opt/app");
  });
});

describe("projectAppearance", () => {
  it("falls back to a gray folder for a mark this build cannot spell", () => {
    expect(projectAppearance({ icon: "nope", color: "nope" })).toEqual({ icon: "folder", color: "gray" });
    expect(projectAppearance({ icon: "globe", color: "red" })).toEqual({ icon: "globe", color: "red" });
  });
});
