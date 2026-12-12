import { expect, it } from "vitest";
import { execute } from "./documentCommands.js";

it("keeps authored feedback through replies, resolution, filtering and reopening", () => {
  let raw = '{"version":1,"elements":[]}';
  const run = (args, author = "user") => {
    const result = JSON.parse(execute(raw, JSON.stringify({ group: "comment", args }), author));
    if (result.content) raw = result.content;
    return result.data;
  };
  const { id } = run({ op: "add", page: "page-1", x: 0, y: 0, text: "Align the title" });
  run({ op: "reply", id, text: "Aligned to the grid" }, "session-42");
  run({ op: "resolve", id });
  const thread = run({ op: "show", id });
  expect(thread).toMatchObject({ author: "user", status: "resolved", timestamp: expect.any(String),
    replies: [{ author: "session-42", text: "Aligned to the grid", timestamp: expect.any(String) }] });
  expect(run({ op: "list" })).toEqual([]);
  expect(run({ op: "list", status: "all" })).toEqual([thread]);
  expect(run({ op: "list", status: "resolved" })).toEqual([thread]);
  run({ op: "reopen", id });
  expect(run({ op: "list", page: "page-1" })).toEqual([{ ...thread, status: "open" }]);
});

it("requires a page for a legacy ID shared by two pages", () => {
  const raw = JSON.stringify({ version: 1, elements: [], pages: ["a", "b"].map(id => ({
    id, name: id, background: "#282828", comments: [{ id: "pin", x: 0, y: 0, text: id }],
  })) });
  const run = (args, input = raw) => JSON.parse(execute(input, JSON.stringify({
    group: "comment", args: { id: "pin", ...args },
  }), "user"));
  for (const op of ["show", "reply", "resolve", "reopen"]) {
    expect(() => run({ op, text: "Fixed" })).toThrow(/--page/);
  }
  for (const op of ["edit", "remove"]) {
    expect(() => run({ op, page: "", text: "Wrong page" })).toThrow(/Unknown Canvas ID/);
  }
  const replied = run({ op: "reply", page: "b", text: "Fixed" });
  const resolved = run({ op: "resolve", page: "b" }, replied.content);
  expect(run({ op: "show", page: "a" }, resolved.content).data).toMatchObject({ status: "open", replies: [] });
  expect(run({ op: "show", page: "b" }, resolved.content).data).toMatchObject({
    status: "resolved", replies: [{ text: "Fixed", author: "user" }],
  });
  expect(run({ op: "reopen", page: "b" }, resolved.content).content).toEqual(replied.content);
});
