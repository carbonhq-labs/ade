// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { groupProjects } from "@/lib/projectMachines";
import { invoke, qualify } from "@/lib/transport";
import type { Project } from "@/types/events";
import NewTaskHeading from "@/components/home/NewTaskHeading";
import { registerComposer } from "@/lib/composerFocus";
import ProjectSelector from "./ProjectSelector";

vi.mock("@/lib/transport", async (original) => ({ ...await original<typeof import("@/lib/transport")>(), invoke: vi.fn() }));
vi.mock("@/lib/servers", () => ({
  useServers: () => [
    { id: "box", name: "Devbox", status: "connected", on: true },
    { id: "studio", name: "Studio", status: "disconnected", on: true, wake: "wake" },
    { id: "win", name: "niisan", status: "connected", on: true },
  ],
  serverName: (id: string) => ({ local: "This Mac", box: "Devbox", studio: "Studio", win: "niisan" })[id],
}));

it("chooses a qualified checkout and wakes a sleeping machine without changing the current pick", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const mac: Project = {
    name: "Carbon", path: "/app", folders: [], color: null, icon: null, pinned: false, space: null, lastSelected: "", remote: null,
  };
  const path = qualify("/repo", "box");
  const projects = groupProjects([mac, { ...mac, path }, { ...mac, path: qualify("/code", "studio") }]);
  const pick = vi.fn();
  await act(async () => root.render(<TooltipProvider>
    <ProjectSelector projects={projects} value={mac.path} onSelect={pick} onAttached={vi.fn()} />
  </TooltipProvider>));
  const click = async (label: string) => {
    const button = [...document.querySelectorAll("button")].find((b) =>
      b.getAttribute("aria-label") === label || b.textContent.includes(label));
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
  };
  await click("Run on, This computer");
  await click("Wake Studio");
  expect(invoke).toHaveBeenCalledWith("wake_server", { server: "studio" }, "local");
  expect(pick).not.toHaveBeenCalled();
  await click("Devbox");
  expect(pick).toHaveBeenCalledWith(path);

  const composer = document.createElement("textarea");
  document.body.append(composer);
  registerComposer(composer);
  onTestFinished(() => {
    registerComposer(null);
    composer.remove();
  });
  await act(async () => root.render(<TooltipProvider>
    <NewTaskHeading projects={projects} projectPath={path} onSelectProject={pick} onAttachProject={vi.fn()} />
  </TooltipProvider>));
  await click("Carbon-Devbox");
  await click("This Mac");
  expect(pick).toHaveBeenLastCalledWith(mac.path);
  await vi.waitFor(() => expect(document.activeElement).toBe(composer));
});

it("lists every machine of a project merged by remote and tells same-named projects apart", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const base = { folders: [], color: null, icon: null, pinned: false, space: null, lastSelected: "" };
  const ade = "github.com/carbonhq-labs/ade";
  const mac: Project = { ...base, name: "ade", path: "/Users/me/ade", remote: ade };
  const win: Project = { ...base, name: "ade-win", path: qualify("\\\\?\\C:\\Users\\Mengde\\ade", "win"), remote: ade };
  const studio: Project = { ...base, name: "ade", path: qualify("/code/ade", "studio"), remote: ade };
  const site: Project = { ...base, name: "site", path: "/Users/me/site", remote: "github.com/a/site" };
  const fork: Project = { ...base, name: "site", path: qualify("/srv/site", "box"), remote: "github.com/b/site" };
  const projects = groupProjects([mac, win, studio, site, fork]);
  expect(projects).toHaveLength(3);
  const pick = vi.fn();
  await act(async () => root.render(<TooltipProvider>
    <ProjectSelector projects={projects} value={mac.path} onSelect={pick} onAttached={vi.fn()} />
  </TooltipProvider>));
  const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label)!;
  await act(async () => button("Project, ade").click());
  expect([...document.querySelectorAll('[role="option"]')].map((o) => o.querySelector("span")?.textContent))
    .toEqual(["ade", "site", "site-Devbox"]);
  await act(async () => root.render(<TooltipProvider>
    <ProjectSelector key="again" projects={projects} value={mac.path} onSelect={pick} onAttached={vi.fn()} />
  </TooltipProvider>));
  await act(async () => button("Run on, This computer").click());
  const rows = [...document.querySelectorAll<HTMLButtonElement>('[aria-label="Run on"] button[aria-pressed]')];
  // This Mac, then by name rather than by server id.
  expect(rows.map((b) => b.textContent)).toEqual(["This computer", "niisan", "Studio"]);
  expect(rows[2].disabled).toBe(true);
  await act(async () => rows[1].click());
  expect(pick).toHaveBeenCalledWith(win.path);
});
