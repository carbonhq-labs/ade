// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import FirstLaunch from "./FirstLaunch";

vi.mock("./Welcome", () => ({ default: ({ start }: { start: () => void }) => <button onClick={start}>Get started</button> }));
vi.mock("./Tour", () => ({ default: () => <p>Tour</p>, tour: [{ name: "One" }, { name: "Two" }] }));
vi.mock("./LocalSetup", () => ({ default: ({ finish }: { finish: () => void }) => <button onClick={finish}>Finish local setup</button> }));
vi.mock("./LandingMorph", () => ({ default: () => null }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function render() {
  await act(async () => root.render(<FirstLaunch><p>Local composer</p></FirstLaunch>));
}
async function click(text: string) {
  const button = [...host.querySelectorAll("button")].find(b => b.textContent === text);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}
it("finishes local setup without an account or service request", async () => {
  const fetch = vi.fn(() => { throw Error("No account service"); });
  vi.stubGlobal("fetch", fetch);
  await render();
  await click("Get started");
  await click("Skip for now");
  await click("Skip tour");
  await click("Finish local setup");
  expect(host.textContent).toContain("Local composer");
  expect(fetch).not.toHaveBeenCalled();
  expect(localStorage.getItem("carbon.onboarding.complete")).toBe("2");
});
it("opens an existing installation without repeating onboarding or sign-in", async () => {
  localStorage.setItem("carbon.cloud-onboarding.complete", "2");
  await render();
  expect(host.textContent).toBe("Local composer");
});
