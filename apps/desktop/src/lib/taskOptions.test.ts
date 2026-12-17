// @vitest-environment happy-dom
import { expect, it } from "vitest";
import { organize, organization } from "./taskOptions";

it("keeps personal folders and pins off the shared task", () => {
  const options = { folders: ["My work"], sharedFolders: ["Review"], tags: ["Design"], pinned: true };
  organize("task", options);
  expect(organization().task).toEqual({ folders: ["My work", "Review"], tags: ["Design"], pinned: true });
});

it("can remove the last folder and tag from a thread", () => {
  organize("thread", { folders: ["Inbox"], tags: ["UI"] });
  organize("thread", { folders: [], tags: [] });
  expect(organization().thread).toMatchObject({ folders: [], tags: [] });
});
