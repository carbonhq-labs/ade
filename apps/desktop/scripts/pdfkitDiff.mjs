import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

async function bitmap(file, dir, name) {
  const out = path.join(dir, name + ".bmp");
  const result = spawnSync("sips", ["-s", "format", "bmp", file, "--out", out], { encoding: "utf8" });
  if (result.status !== 0) throw Error(`sips could not read ${file}: ${result.stderr}`);
  const bytes = await readFile(out);
  const [width, height, bits] = [bytes.readInt32LE(18), bytes.readInt32LE(22), bytes.readUInt16LE(28)];
  if (bits !== 24 && bits !== 32) throw Error(`Unexpected ${bits}-bit bitmap from sips`);
  return { bytes, width, height: Math.abs(height), offset: bytes.readUInt32LE(10), step: bits / 8, flipped: height > 0 };
}

/**
 * Renders a PDF's first page with macOS's PDFKit renderer (sips, the engine behind Preview and Quick
 * Look, at one pixel per point) and answers the share of its pixels that differ from a PNG by more
 * than 15% in any channel. Answers null off macOS, where there is no PDFKit to ask.
 */
export async function pdfkitDifference(pdf, png) {
  if (process.platform !== "darwin") return null;
  const dir = await mkdtemp(path.join(tmpdir(), "pdfkit-"));
  try {
    const [a, b] = [await bitmap(pdf, dir, "pdf"), await bitmap(png, dir, "png")];
    if (a.width !== b.width || a.height !== b.height) throw Error(`PDF renders ${a.width}×${a.height}, PNG is ${b.width}×${b.height}`);
    const row = (image, y) => image.offset + (image.flipped ? image.height - 1 - y : y) * Math.ceil((image.width * image.step) / 4) * 4;
    // sips writes straight alpha in a 32-bit bitmap's fourth byte. Both sides go onto white, or a
    // transparent corner reads as black whatever was painted there.
    const onWhite = (image, i, c) => {
      const alpha = image.step === 4 ? image.bytes[i + 3] / 255 : 1;
      return image.bytes[i + c] * alpha + 255 * (1 - alpha);
    };
    let differing = 0;
    for (let y = 0; y < a.height; y++)
      for (let x = 0; x < a.width; x++) {
        const [i, j] = [row(a, y) + x * a.step, row(b, y) + x * b.step];
        for (let c = 0; c < 3; c++)
          if (Math.abs(onWhite(a, i, c) - onWhite(b, j, c)) > 38) { differing++; break; }
      }
    return differing / (a.width * a.height);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
