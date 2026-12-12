// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ProjectSidebarDemo } from "./projectSidebar";

vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));

it("moves projects with their chats and changes pins only when crossing sections", async ({ onTestFinished }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  await act(async () => root.render(<ProjectSidebarDemo />));
  const rows = () => [...host.querySelectorAll<HTMLElement>("[data-project-row]")];
  const names = () => rows().map((r) => r.firstElementChild!.textContent);
  const first = names();
  expect(first).toHaveLength(6);
  const gesture = async (from: number, d: number, end = "pointerup", height = 99) => {
    const row = rows()[from].firstElementChild as HTMLElement;
    row.setPointerCapture = vi.fn();
    let top = 0;
    rows().forEach((el, i) => {
      const rect = new DOMRect(0, top, 120, i === from ? height : 99);
      el.getBoundingClientRect = () => rect;
      top += rect.height + 1;
    });
    const dispatch = (type: string, clientY: number) => act(async () => {
      row.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientY, pointerId: 1, button: 0 }));
    });
    await dispatch("pointerdown", 10);
    await dispatch("pointermove", d + 10);
    const pin = row.querySelector("[aria-label='Pin project'],[aria-label='Unpin project']")?.getAttribute("aria-label");
    expect(row.setPointerCapture).toHaveBeenCalled();
    await act(async () => {
      const target = end === "lostpointercapture" ? document : row;
      target.dispatchEvent(new PointerEvent(end, { bubbles: true, pointerId: 1 }));
      if (end === "pointerup") row.click();
    });
    expect(document.body.classList.contains("session-drag")).toBe(false);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    await new Promise((resolve) => setTimeout(resolve, 0));
    return pin;
  };
  expect(await gesture(2, -110)).toBeUndefined();
  expect(names()).toEqual([first[0], first[2], first[1], ...first.slice(3)]);
  expect(rows()[1].textContent).toContain("Port CLI to Rust");
  expect(await gesture(1, -110)).toBe("Pin project");
  expect(names()).toEqual([first[2], first[0], first[1], ...first.slice(3)]);
  expect(await gesture(0, 210, "pointercancel")).toBe("Unpin project");
  expect(names()[0]).toBe(first[2]);
  expect(await gesture(0, 210)).toBe("Unpin project");
  expect(names()).toEqual(first);
  expect(await gesture(0, 60, "pointerup", 199)).toBe("Unpin project");
  expect(names()).toEqual([first[1], first[0], ...first.slice(2)]);
  await gesture(1, -110, "lostpointercapture");
  expect(names()[0]).toBe(first[1]);
  await act(async () => (rows()[0].firstElementChild as HTMLElement).click());
  expect(rows()[0].firstElementChild!.getAttribute("aria-expanded")).toBe("false");
});
