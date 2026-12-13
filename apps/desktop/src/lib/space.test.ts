import { describe, expect, it } from "vitest";

import {
  activeSpace,
  allowedInSpace,
  displayPath,
  inSpace,
  moveSpace,
  orderProjects,
  projectMove,
  sessionInSpace,
  spaceNames,
} from "@/lib/space";
import type { Project } from "@/types/events";

const project = (path: string, space: string | null): Project => ({
  path,
  name: path,
  folders: [],
  icon: null,
  color: null,
  pinned: false,
  space,
  lastSelected: "2026-08-01T00:00:00Z",
  remote: null,
});

const projects = [
  project("/work/api", "Work"),
  project("/work/web", "Work"),
  project("/me/blog", "Personal"),
  project("/me/scratch", null),
];

describe("spaces", () => {
  it("lists tags and declared names as one set, declared order first", () => {
    expect(spaceNames(projects)).toEqual(["Personal", "Work"]);
    // A space just made holds nothing, and a name is not doubled by being both
    // declared and carried. The reader's own arrangement leads; a tag they have
    // never declared follows it.
    expect(spaceNames(projects, ["Work", "Side"])).toEqual([
      "Work",
      "Side",
      "Personal",
    ]);
  });

  it("steps a space one place and refuses to fall off either end", () => {
    const names = ["Work", "Side", "Personal"];
    expect(moveSpace(names, "Side", -1)).toEqual(["Side", "Work", "Personal"]);
    expect(moveSpace(names, "Side", 1)).toEqual(["Work", "Personal", "Side"]);
    // The ends are where the buttons are disabled, so a move arriving anyway
    // must not wrap the space around to the other end.
    expect(moveSpace(names, "Work", -1)).toEqual(names);
    expect(moveSpace(names, "Personal", 1)).toEqual(names);
    expect(moveSpace(names, "Gone", 1)).toEqual(names);
  });

  it("falls back to every project when the stored space no longer exists", () => {
    expect(activeSpace(projects, "Work")).toBe("Work");
    expect(activeSpace(projects, "Gone")).toBeNull();
    // An empty space is still a space, or switching to one just made would
    // silently show every session in the app.
    expect(activeSpace(projects, "Side", ["Side"])).toBe("Side");
  });

  it("holds only its own projects, and holds all of them with no space", () => {
    expect(inSpace(projects, "Work").map((p) => p.path)).toEqual([
      "/work/api",
      "/work/web",
    ]);
    expect(inSpace(projects, null)).toHaveLength(4);
    expect(inSpace(projects, "Side")).toEqual([]);
  });

  it("hides a session whose project is filed elsewhere or nowhere", () => {
    expect(sessionInSpace(projects, "Work", "/work/api")).toBe(true);
    expect(sessionInSpace(projects, "Work", "/me/blog")).toBe(false);
    expect(sessionInSpace(projects, "Work", "/me/scratch")).toBe(false);
    // Nothing is hidden until a space is chosen, including a project the app
    // has never heard of.
    expect(sessionInSpace(projects, null, "/elsewhere")).toBe(true);
  });

  it("refuses to announce a session it cannot place, but only under a space", () => {
    // The index carries one side of the archived split at a time, so an
    // unknown project is not a project filed here.
    expect(allowedInSpace(projects, "Work", null)).toBe(false);
    expect(allowedInSpace(projects, "Work", "/me/blog")).toBe(false);
    expect(allowedInSpace(projects, "Work", "/work/api")).toBe(true);
    // Nothing is refused before a space is chosen, unknown included.
    expect(allowedInSpace(projects, null, undefined)).toBe(true);
  });

  it("drops the leading slash and nothing else", () => {
    expect(displayPath("/Users/y/proj")).toBe("Users/y/proj");
    expect(displayPath("C:/proj")).toBe("C:/proj");
  });
});

describe("orderProjects", () => {
  const vps = project("carbon://vps/root/app", null);
  const merged = [...projects, vps];
  const paths = (list: Project[]) => list.map((p) => p.path);

  it("keeps the merged order when nothing is stored", () => {
    expect(paths(orderProjects(merged, []))).toEqual(paths(merged));
  });

  it("puts a remote project where the reader dropped it", () => {
    const order = [vps.path, ...paths(projects)];
    expect(paths(orderProjects(merged, order))).toEqual(order);
  });

  it("puts a project the order never named last", () => {
    expect(paths(orderProjects(merged, [vps.path, "/work/api"]))).toEqual([
      vps.path,
      "/work/api",
      "/work/web",
      "/me/blog",
      "/me/scratch",
    ]);
  });
});

describe("projectMove", () => {
  const a = project("a", "Work");
  const b = project("b", "Work");
  const hidden = project("hidden", "Personal");
  const pin = { ...project("pin", "Work"), pinned: true };

  it("counts projects hidden by a profile when moving in either direction", () => {
    const list = [a, hidden, pin, b];
    expect(projectMove(list, "a", "b")).toEqual({ delta: 3, pinned: undefined });
    expect(projectMove(list, "b", "a")).toEqual({ delta: -3, pinned: undefined });
  });

  it("inserts before a pin and after a non-pin even when Settings has them reversed", () => {
    const list = [a, hidden, pin];
    expect(projectMove(list, "a", "pin")).toEqual({ delta: 1, pinned: true });
    expect(projectMove(list, "pin", "a")).toEqual({ delta: -1, pinned: false });
    expect(projectMove([a, pin], "a", "pin")).toEqual({ delta: 0, pinned: true });
    expect(projectMove([pin, a], "pin", "a")).toEqual({ delta: 1, pinned: false });
  });

  it("ignores a drop when either project has disappeared", () => {
    expect(projectMove([a], "a", "b")).toBeNull();
    expect(projectMove([b], "a", "b")).toBeNull();
  });
});
