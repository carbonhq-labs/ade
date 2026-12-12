import { expect, it } from "vitest";
import type { Attachment } from "@/types/events";
import { addCanvasAnnotations, editAnnotation, readAnnotations, removeAnnotation, toInputs } from "./useAnnotations";

const note = {
  url: "home.canvas.json#page", title: "Home", target: { kind: "region" as const },
  rect: { x: 0, y: 0, width: 20, height: 10 },
};
const image: Attachment = { path: "crop.png", name: "crop.png", mimeType: "image/png", size: 40, isImage: true, preview: null };

it("keeps batch order and composer edits when crops arrive out of order", async () => {
  const key = "slow-crop";
  let finish!: (image: Attachment) => void;
  const first = addCanvasAnnotations(key, [{ ...note, note: "First", crop: new Promise(resolve => { finish = resolve; }) }]);
  const [reserved] = readAnnotations(key);
  expect(reserved.preparing).toBe(true);
  editAnnotation(key, reserved.id, "Edited first");
  expect(await addCanvasAnnotations(key, [{ ...note, note: "Second", crop: Promise.reject(Error("Capture failed")) }])).toBe(false);
  expect(readAnnotations(key)[1].captureFailed).toBe(true);
  finish(image);
  await first;
  expect(toInputs(readAnnotations(key), a => a.imagePath)).toEqual([
    { ...note, note: "Edited first", imagePath: image.path }, { ...note, note: "Second", imagePath: null },
  ]);
  expect(readAnnotations(key).some(a => a.preparing)).toBe(false);
});

it("keeps a removed note out of the draft when its crop finishes", async () => {
  const key = "removed-crop";
  const capture = addCanvasAnnotations(key, [{ ...note, note: "Remove me", crop: Promise.resolve(image) }]);
  removeAnnotation(key, readAnnotations(key)[0].id);
  await capture;
  expect(readAnnotations(key)).toEqual([]);
});
