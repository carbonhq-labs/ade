// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installNewTabIntent, wantsNewTab } from "./newTabIntent";

const platform = vi.hoisted(() => ({ mac: true }));
vi.mock("./platform", () => ({ get IS_MAC() { return platform.mac; } }));

describe.each([true, false])("new-tab intent (macOS: %s)", (mac) => {
  let uninstall: () => void;
  let seen: boolean[];
  const button = (marked: boolean) => {
    const b = document.createElement("button");
    if (marked) b.setAttribute("data-opens-tab", "");
    b.addEventListener("click", () => seen.push(wantsNewTab()));
    document.body.append(b);
    return b;
  };
  const middle = (el: Element) =>
    el.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true }));
  const click = (el: Element, accelerator = false) =>
    el.dispatchEvent(new MouseEvent("click", {
      bubbles: true, cancelable: true, metaKey: accelerator && mac, ctrlKey: accelerator && !mac,
    }));

  beforeEach(() => { platform.mac = mac; seen = []; uninstall = installNewTabIntent(); });
  afterEach(() => { uninstall(); document.body.innerHTML = ""; });

  it("replays a middle-click on a navigation control as a new-tab click", () => {
    const row = button(true);
    const label = document.createElement("span");
    row.append(label);
    middle(label);
    expect(seen).toEqual([true]);
    expect(wantsNewTab()).toBe(false);
  });

  it("leaves a middle-click on an ordinary action alone", () => {
    middle(button(false));
    expect(seen).toEqual([]);
  });

  it("gives the platform accelerator click the intent on navigation controls only", () => {
    click(button(true), true);
    click(button(false), true);
    click(button(true));
    expect(seen).toEqual([true, false, false]);
  });

  it("leaves the other platform modifier and mixed modifiers alone", () => {
    const row = button(true);
    row.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: !mac, ctrlKey: mac }));
    row.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true, ctrlKey: true }));
    expect(seen).toEqual([false, false]);
  });

  it("does nothing once uninstalled", () => {
    uninstall();
    const row = button(true);
    middle(row);
    click(row, true);
    expect(seen).toEqual([false]);
  });
});
