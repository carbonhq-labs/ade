// @vitest-environment happy-dom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import WorktreeMenu from "./WorktreeMenu";

vi.mock("@/components/ShortcutKeys", () => ({ default: () => null }));

it("keeps checkout choices separate from searchable worktree bases", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  const refresh = vi.fn();
  const select = vi.fn();
  function Menu() {
    const [worktree, setWorktree] = useState(false);
    return (
      <TooltipProvider>
        <WorktreeMenu
          useWorktree={worktree}
          onToggleWorktree={() => setWorktree(!worktree)}
          branch={worktree ? null : "main"}
          branches={{
            current: "main", defaultBase: "origin/main", dirty: 2,
            branches: ["main", "release"], worktreeBases: ["main", "origin/main", "origin/release"],
          }}
          onSelectBranch={select}
          onOpenBranches={refresh}
        />
      </TooltipProvider>
    );
  }
  await act(() => root.render(<Menu />));
  const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;
  const open = () => act(() => {
    find('[aria-label="Additional settings"]').dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const branch = () => find('[data-slot="dropdown-menu-sub-trigger"]');
  const choices = () => [...document.querySelectorAll('[role="menuitemradio"]')].map((row) => row.textContent);
  expect(host.textContent).toBe("");
  await open();
  expect(refresh).toHaveBeenCalledOnce();
  expect(branch().textContent).toContain("main (current)");
  await act(() => branch().click());
  expect(choices()).toEqual(["main", "release"]);
  expect(document.body.textContent).toContain("2 uncommitted changes");
  await act(() => find('[role="menuitemradio"]').click());
  expect(select).toHaveBeenCalledWith("main");

  await open();
  await act(() => find('[role="menuitemcheckbox"]').click());
  expect(branch().textContent).toContain("origin/main");
  await act(() => branch().click());
  expect(choices()).toEqual(["origin/main", "main", "origin/release"]);
  expect(find('[role="menuitemradio"][aria-checked="true"]').textContent).toBe("origin/main");
  expect(document.body.textContent).not.toContain("uncommitted");
  const search = find('[aria-label="Search branches"]') as HTMLInputElement;
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "REL");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(choices()).toEqual(["origin/release"]);
  await act(() => {
    search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(select).toHaveBeenLastCalledWith("origin/release");
});
