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
  ],
  serverName: (id: string) => ({ local: "This Mac", box: "Devbox", studio: "Studio" })[id],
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
  await click("Project and machine, Carbon, This Mac");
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
