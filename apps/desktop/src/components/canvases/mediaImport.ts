import { maxCanvasBytes } from "./canvasSave";
import { newLayer, type Layer } from "./document";
import { importSvg } from "./svgImport.js";

const formats: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm", svg: "image/svg+xml",
};

export const mediaExtensions = Object.keys(formats);
const mimeTypes = new Set(Object.values(formats));
export const mediaAccept = [...mediaExtensions.map(ext => "." + ext), ...mimeTypes].join(",");
export function mediaType(name: string, mime = "") {
  if (mimeTypes.has(mime)) return mime;
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  return Object.hasOwn(formats, extension) ? formats[extension] : undefined;
}

export function checkMediaBytes(bytes: number) {
  if (4 * Math.ceil(bytes / 3) > maxCanvasBytes) throw Error("These files exceed the 256 MiB canvas document limit.");
}

function dataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function mediaPreview(src: string, video: boolean, name: string) {
  const element = video ? document.createElement("video") : new Image();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<{ width: number; height: number; poster?: string }>((resolve, reject) => {
      element.onerror = () => reject(new Error(`Could not open ${name}. Its format may be unsupported.`));
      if (element instanceof HTMLVideoElement) {
        // Background webviews can defer decoding until the player is visible.
        timeout = setTimeout(() => resolve({ width: element.videoWidth || 320, height: element.videoHeight || 180 }), 5000);
        element.preload = "auto";
        element.muted = true;
        element.playsInline = true;
        element.onloadeddata = () => {
          const width = element.videoWidth, height = element.videoHeight;
          if (!width || !height) return reject(new Error(`${name} has no video track.`));
          const poster = document.createElement("canvas");
          const scale = Math.min(1, 960 / Math.max(width, height));
          poster.width = Math.max(1, Math.round(width * scale));
          poster.height = Math.max(1, Math.round(height * scale));
          poster.getContext("2d")?.drawImage(element, 0, 0, poster.width, poster.height);
          resolve({ width, height, poster: poster.toDataURL("image/jpeg") });
        };
      } else element.onload = () => resolve({ width: element.naturalWidth, height: element.naturalHeight });
      element.src = src;
      if (element instanceof HTMLVideoElement) void element.play().catch(() => {});
    });
  } finally {
    clearTimeout(timeout);
    if (element instanceof HTMLVideoElement) {
      element.removeAttribute("src");
      element.load();
    }
  }
}

export async function importMedia(file: File, page: string, parent: string | null) {
  const type = mediaType(file.name, file.type);
  if (!type) throw Error("Choose an image, video or SVG file.");
  if (type === "image/svg+xml") {
    if (file.size > 5 << 20) throw Error("SVG exceeds 5 MB.");
    return importSvg(await file.text(), { page, parent });
  }
  checkMediaBytes(file.size);
  const video = type.startsWith("video/");
  const blob = file.slice(0, file.size, type);
  const url = URL.createObjectURL(blob);
  let size;
  try {
    size = await mediaPreview(url, video, file.name);
  } finally {
    URL.revokeObjectURL(url);
  }
  const src = await dataUrl(blob);
  const layer = newLayer(video ? "Video" : "Rectangle", page, parent, 0, 0);
  layer.name = file.name;
  layer.style.width = size.width + "px";
  layer.style.height = size.height + "px";
  if (video) {
    layer.video = src;
    layer.poster = size.poster;
    layer.effects = [];
  } else {
    Object.assign(layer.effects[0].fields, { type: "Image", image: src, fit: "contain" });
  }
  return { layers: [layer], root: layer.id, dropped: [] as string[] };
}


export function fitMedia(layer: Layer, availableWidth: number, availableHeight: number) {
  if (layer.kind !== "Video" && !layer.effects.some(e => e.fields.type === "Image")) return;
  const width = parseFloat(layer.style.width), height = parseFloat(layer.style.height);
  const scale = Math.min(1, availableWidth / width, availableHeight / height) || 1;
  layer.style.width = Math.max(1, Math.round(width * scale)) + "px";
  layer.style.height = Math.max(1, Math.round(height * scale)) + "px";
}
