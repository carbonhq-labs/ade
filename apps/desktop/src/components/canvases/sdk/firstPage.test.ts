import { expect, it, vi } from "vitest";
import { newLayer, type Document } from "../document";
import { firstPage, readFirstPage } from "./firstPage";

const frame = newLayer("Frame", "p1", null, 0, 0);
const child = newLayer("Text", "p1", frame.id, 10, 10);
const other = newLayer("Rectangle", "p2", null, 0, 0);
const saved: Document = {
  version: 1,
  pages: [{ id: "p1", name: "One", background: "#fff" }, { id: "p2", name: "Two", background: "#000" }],
  elements: [frame, other, child],
  tokens: [],
};

it("keeps the first page's layers and every page", () => {
  const doc = firstPage(JSON.stringify(saved));
  expect(doc.elements.map((l) => l.id)).toEqual([frame.id, child.id]);
  expect(doc.pages.map((p) => p.id)).toEqual(["p1", "p2"]);
});

it("hands reads back to the main thread when the worker dies", async () => {
  vi.resetModules();
  class Dying {
    onerror: (() => void) | null = null;
    postMessage() {
      queueMicrotask(() => this.onerror?.());
    }
  }
  vi.stubGlobal("Worker", Dying);
  try {
    const fresh = await import("./firstPage");
    const doc = await fresh.readFirstPage(JSON.stringify(saved));
    expect(doc.elements.map((l) => l.id)).toEqual([frame.id, child.id]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("parses on the main thread where no worker can start", async () => {
  const doc = await readFirstPage(JSON.stringify(saved));
  expect(doc.elements).toHaveLength(2);
});
