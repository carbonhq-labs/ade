// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import * as transport from "@/lib/transport";
import * as cloud from "@/lib/workspaceCloud";
import { ManagedHandoff } from "./ManagedHandoff";

const scope = { workspace: "studio", id: "task" };
const props = { ...scope, repo: "team/project", harness: "codex" };
const cwd = "/Projects/App";
const project = { path: cwd, remote: "github.com/Team/Project" };
const session = { sessionId: "local-1", harness: props.harness, title: "Update search", projectPath: cwd, cwd: `${cwd}/.claude/worktrees/search` };
const button = (name: string) => [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent) === name);

async function click(name: string) {
  expect(button(name), name).toBeDefined();
  await act(async () => button(name)!.click());
}

async function confirm(name: string) {
  expect(button(name)!.disabled).toBe(true);
  await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  expect(button(name)!.disabled).toBe(false);
  await click(name);
}

async function choose(name: string, value: string) {
  await act(async () => { button(name)!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  const selected = options.find(o => o.textContent?.startsWith(value));
  expect(selected, value).toBeDefined();
  await act(async () => selected!.click());
  return options.map(o => o.textContent);
}

let root: ReturnType<typeof createRoot>;
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function fixture() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const checkpoint = {
    head: "ab".repeat(20), harness: props.harness, title: session.title, model: "default", fast: false, effort: null,
    history: [{ payload: { type: "user_message", text: "Improve search" } }, { payload: { type: "assistant_text", text: "Fixed it." } }],
    changes: [
      { path: "src/search.ts", original: btoa("old line"), content: btoa("caf\xc3\xa9") },
      { path: "new.txt", original: null, content: "" },
      { path: "old.txt", original: btoa("removed line"), content: null },
    ],
  };
  const projects = [{ ...project }, { path: "/other", remote: "github.com/other/project" }, { ...project, path: "carbon://remote/repo" }];
  const chat = { session: "cloud-1", working: false };
  const invoke = vi.spyOn(transport, "invoke").mockImplementation(async command => {
    if (command === "list_projects") return projects;
    if (command === "list_session_index_items") return [session, { ...session, title: "Other agent", harness: "pi" },
      { ...session, title: "Running", status: "in_progress" }, { ...session, title: "Elsewhere", projectPath: "/other" },
      { ...session, title: "Deleted", worktreeRemoved: true }, { ...session, title: "Remote", cwd: "carbon://remote/app" }];
    if (command === "session_index_item") return session;
    if (command === "github_repo") return props.repo;
    if (command === "managed_capture") return checkpoint;
    if (command === "managed_restore") return { sessionId: "new", cwd: "/worktrees/new", title: checkpoint.title };
    throw new Error(`Unexpected command: ${command}`);
  });
  const request = vi.spyOn(cloud, "request").mockImplementation(async action => {
    if (action === "read") return chat;
    if (action === "handoffCapture") return checkpoint;
    if (action === "handoffRestore") return { session: "cloud-2" };
    throw new Error(`Unexpected request: ${action}`);
  });
  const refresh = vi.spyOn(cloud, "loadOverview").mockResolvedValue({} as cloud.Overview);
  await act(async () => root.render(<ManagedHandoff {...props} />));
  return { projects, chat, checkpoint, invoke, request, refresh };
}

it("reviews the exact Cloud checkpoint before creating a separate local worktree", async () => {
  const { projects, checkpoint, request, invoke, refresh } = await fixture();
  projects.push({ ...project, path: "/another-copy" });
  await click("Cloud to local");
  expect(button("Review checkpoint")!.disabled).toBe(true);
  expect(await choose("Local checkout", cwd)).toEqual([cwd, "/another-copy"]);
  expect(request).not.toHaveBeenCalled();
  await click("Review checkpoint");
  expect(request).toHaveBeenCalledWith("handoffCapture", scope);
  expect(invoke).not.toHaveBeenCalledWith("managed_restore", expect.anything(), transport.LOCAL);
  for (const text of ["src/search.ts", "old line", "café", "new.txt", "Added", "old.txt", "Deleted", "removed line",
    "Improve search", "Fixed it.", "secrets", "Ignored files", "attachments", "running processes", "exact same commit"]) {
    expect(document.body.textContent).toContain(text);
  }
  await confirm("Create local session");
  expect(invoke).toHaveBeenCalledWith("managed_restore", { cwd, checkpoint, inPlace: false }, transport.LOCAL);
  expect(invoke.mock.calls.every(([, , server]) => server === transport.LOCAL)).toBe(true);
  expect(document.querySelector('[role="status"]')?.textContent).toContain("/worktrees/new");
  expect(refresh).toHaveBeenCalledOnce();
});

it("keeps local data off Cloud until confirmation and guards the replacement with the reviewed session", async () => {
  const { chat, checkpoint, request, invoke, refresh } = await fixture();
  await click("Local to Cloud");
  expect(button("Review checkpoint")!.disabled).toBe(true);
  expect(await choose("Local session", session.title)).toHaveLength(1);
  await click("Review checkpoint");
  expect(request.mock.calls).toEqual([["read", scope]]);
  expect(invoke).toHaveBeenCalledWith("github_repo", { cwd: session.cwd }, transport.LOCAL);
  expect(invoke).toHaveBeenCalledWith("managed_capture", { sessionId: session.sessionId }, transport.LOCAL);
  expect(document.body.textContent).toContain("read-only");
  expect(document.body.textContent).toContain("revokes preview links");
  chat.session = "different";
  await confirm("Replace Cloud conversation");
  expect(request.mock.calls.at(-1)).toEqual(["handoffRestore", { ...scope, expectedSession: "cloud-1", checkpoint }]);
  expect(invoke.mock.calls.every(([, , server]) => server === transport.LOCAL)).toBe(true);
  expect(refresh).toHaveBeenCalledOnce();
});

it("refuses a missing or busy destination before capturing local data", async () => {
  const { chat, invoke } = await fixture();
  await click("Local to Cloud");
  await choose("Local session", session.title);
  for (const state of [{ session: "", working: false }, { session: "cloud-1", working: true }]) {
    Object.assign(chat, state);
    await click("Review checkpoint");
    expect(document.querySelector('[role="alert"]')).not.toBeNull();
    expect(button("Replace Cloud conversation")).toBeUndefined();
  }
  expect(invoke.mock.calls.some(([cmd]) => cmd === "managed_capture")).toBe(false);
});

it("does not offer a remote checkout, another repository, or a changed agent", async () => {
  const { projects, checkpoint, request } = await fixture();
  projects.shift();
  await click("Cloud to local");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Add a local checkout");
  expect(request).not.toHaveBeenCalled();
  projects.push(project);
  await click("Cloud to local");
  checkpoint.harness = "pi";
  await click("Review checkpoint");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("same agent");
  expect(button("Create local session")).toBeUndefined();
});

it("discards a cancelled preview and never restores to a different repository or task", async () => {
  const { projects, invoke } = await fixture();
  await click("Cloud to local");
  await click("Review checkpoint");
  await click("Cancel");
  expect(document.body.textContent).not.toContain("Improve search");
  await click("Cloud to local");
  await click("Review checkpoint");
  projects[0].remote = "github.com/team/fork";
  await confirm("Create local session");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("no longer matches");
  expect(invoke.mock.calls.some(([cmd]) => cmd === "managed_restore")).toBe(false);
  projects[0].remote = project.remote;
  await click("Review checkpoint");
  expect(button("Create local session")).toBeDefined();
  await act(async () => root.render(<ManagedHandoff {...props} id="different-task" />));
  expect(button("Create local session")).toBeUndefined();
});

it("requires a new review after a failed write and does not show a success message", async () => {
  const { request, refresh } = await fixture();
  await click("Local to Cloud");
  await choose("Local session", session.title);
  await click("Review checkpoint");
  request.mockRejectedValueOnce(new Error("The Cloud checkout has uncommitted changes."));
  await confirm("Replace Cloud conversation");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("uncommitted changes");
  expect(document.querySelector('[role="status"]')).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
  await click("Review checkpoint");
  expect(button("Replace Cloud conversation")!.disabled).toBe(true);
});
