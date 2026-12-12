import { expect, it, vi } from "vitest";

vi.mock("@/lib/platform", () => ({ IS_WINDOWS: true }));
vi.mock("@/lib/transport", () => ({}));

it("keeps each Windows Studio origin on its own WebView2 localhost subdomain", async () => {
  const { studioUrl } = await import("./videos");
  const id = "328232d1-1108-4437-8038-257b15445b14";
  const url = new URL(studioUrl({ server: "local", id }));
  expect(url.origin).toBe(`http://carbonstudio.local--${id}.localhost`);
  expect(url.hash).toBe(`#project/${id}`);
  expect(new URL(studioUrl({ server: "other", id })).origin).not.toBe(url.origin);
});
