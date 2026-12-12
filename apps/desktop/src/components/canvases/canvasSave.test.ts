import { createHash, randomBytes, webcrypto } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { newLayer, readDocument, type Document } from "./document";
import {
  applyCanvasPatch,
  canvasContent,
  checkCanvasImportSize,
  canvasPatch,
  prepareCanvasSave,
  type CanvasSavePayload,
} from "./canvasSave";

const raw = '{"version":1,"elements":[],"extra":{"unicode":"é ☁️"}}';
afterEach(() => vi.unstubAllGlobals());

it("preserves serialization bytes, property order and unknown fields across edits, deletion and undo", () => {
  let before = readDocument(raw);
  let mirror = structuredClone(before);
  const history = [before];
  for (let n = 0; n < 4; n++) {
    const next = {
      ...before,
      pages: [
        { ...before.pages[0], name: `Page ${n}`, comments: [{ id: "pin", x: n, y: 8, text: 'é ☁️ \\ "\n' }] },
      ],
      elements:
        n % 2
          ? []
          : [
              {
                id: "layer",
                page: "page-1",
                parent: null,
                kind: "Rectangle" as const,
                name: "box",
                text: "",
                x: n,
                y: 0,
                style: {},
                effects: [],
              },
            ],
    };
    mirror = applyCanvasPatch(mirror, structuredClone(canvasPatch(before, next)));
    expect(canvasContent(mirror)).toBe(canvasContent(next));
    history.push(next);
    before = next;
  }
  for (const next of history.reverse()) {
    mirror = applyCanvasPatch(mirror, structuredClone(canvasPatch(before, next)));
    expect(canvasContent(mirror)).toBe(canvasContent(next));
    before = next;
  }
  const reordered = {
    tokens: before.tokens,
    elements: before.elements,
    version: before.version,
    pages: before.pages,
  };
  mirror = applyCanvasPatch(mirror, structuredClone(canvasPatch(before, reordered)));
  expect(canvasContent(mirror)).toBe(canvasContent(reordered));
});

// 5,000 layers already make a whole-array patch ~700 KB against the 400-byte bound. 100,000 spent
// 4s cloning and stringifying a 25 MB document, which proved nothing more and timed out under load.
it("posts only the changed layer for a 5,000-layer document", () => {
  const doc = readDocument(raw);
  doc.elements = Array.from({ length: 5_000 }, (_, i) => ({
    id: String(i),
    page: "page-1",
    parent: null,
    kind: "Rectangle",
    name: "box",
    text: "",
    x: i,
    y: 0,
    style: { width: "10px" },
    effects: [],
  }));
  const next: Document = {
    ...doc,
    elements: doc.elements.map((layer, i) => (i === 2_500 ? { ...layer, x: 4 } : layer)),
  };
  const patch = canvasPatch(doc, next);
  expect(patch.arrays[0][1].entries).toEqual([[2_500, next.elements[2_500]]]);
  expect(JSON.stringify(patch).length).toBeLessThan(400);
  const mirror = applyCanvasPatch(structuredClone(doc), structuredClone(patch));
  expect(canvasContent(mirror)).toBe(canvasContent(next));
});

// The frame limit is a fixed 16 MiB, so crossing it means gzipping ~24 MB of incompressible media:
// each clip must pass alone and fail together. That is 2-3s idle and 10s under load.
it("checks the combined encoded media against the save frame limit", { timeout: 30_000 }, async () => {
  vi.stubGlobal("crypto", webcrypto);
  const location = { projectPath: "/studio", folder: "", name: "media", archived: false };
  const doc = readDocument(raw);
  const clip = { ...newLayer("Video", "page-1", null, 0, 0),
    video: "data:video/webm;base64," + randomBytes(7 << 20).toString("base64") };
  doc.elements.push(clip);
  await expect(checkCanvasImportSize(doc, location)).resolves.toBeUndefined();
  doc.elements.push({ ...clip, id: "second" });
  await expect(checkCanvasImportSize(doc, location)).rejects.toThrow(/too large to save/);
});
it("gzip keeps UTF-8 content exact and hashes the original disk bytes", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const previous = raw + " ".repeat(1 << 20);
  const content = canvasContent(readDocument(raw));
  const encoded = await prepareCanvasSave(previous, content);
  expect(encoded.gzip).toBe(true);
  expect(encoded.previous).toBe(createHash("sha256").update(previous).digest("hex"));
  expect(gunzipSync(Buffer.from(encoded.content, "base64")).toString()).toBe(content);
});

it.each(["CompressionStream", "crypto"])("keeps plain saves available without %s", async (key) => {
  vi.stubGlobal(key, undefined);
  const previous = raw + " ".repeat(1 << 20);
  expect(await prepareCanvasSave(previous, raw)).toEqual({
    previous,
    content: raw,
  } satisfies CanvasSavePayload);
});
