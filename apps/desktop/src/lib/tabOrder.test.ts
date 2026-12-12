import { describe, expect, it } from "vitest";

import { moveKey, reconcile, conversationAt } from "./tabOrder";

describe("reconcile", () => {
  it("keeps the reader's order and appends what is new", () => {
    expect(reconcile(["changes", "chat"], ["chat", "changes", "file:/a"])).toEqual([
      "changes",
      "chat",
      "file:/a",
    ]);
  });

  it("puts a new tab's page where the new tab was", () => {
    expect(
      reconcile(["page:1", "blank:1", "chat"], ["chat", "page:1", "page:2"]),
    ).toEqual(["page:1", "page:2", "chat"]);
  });

  it("puts Files back where the last file was", () => {
    expect(reconcile(["file:/a", "chat"], ["chat", "files"])).toEqual(["files", "chat"]);
  });

  it("never lets one kind take another's slot", () => {
    expect(reconcile(["chat", "page:1"], ["chat", "file:/a"])).toEqual(["chat", "file:/a"]);
  });
});

describe("moveKey", () => {
  it("moves a key to the index the drag answered", () => {
    expect(moveKey(["a", "b", "c"], "a", 2)).toEqual(["b", "c", "a"]);
  });
});

describe("a conversation dragged along a shared row", () => {
  // The Atom's row: its chat and an expanded page, then two task tabs.
  const row = [
    { key: "chat" }, { key: "page:1" },
    { key: "conv:t1", sibling: true }, { key: "conv:t2", sibling: true },
  ];

  it("counts the conversation on screen as one place, whatever its tabs", () => {
    expect(conversationAt(row, "conv:t2", 2)).toBe(1);
    expect(conversationAt(row, "conv:t1", 3)).toBe(2);
  });

  it("puts a drop inside the conversation's own tabs after them", () => {
    expect(conversationAt(row, "conv:t2", 1)).toBe(1);
    expect(conversationAt(row, "conv:t2", 0)).toBe(0);
  });

  it("works with conversations on both sides", () => {
    const task = [{ key: "conv:a", sibling: true }, { key: "chat" }, { key: "diff" }, { key: "conv:t2", sibling: true }];
    expect(conversationAt(task, "conv:t2", 1)).toBe(1);
    expect(conversationAt(task, "conv:t2", 3)).toBe(2);
  });
});
