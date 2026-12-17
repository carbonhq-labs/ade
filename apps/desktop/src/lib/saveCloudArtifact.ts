import { invoke, LOCAL } from "@/lib/transport";

const MAX_BYTES = 8 * 1024 * 1024;
const PASSIVE_EXTENSION = /\.(?:bin|txt|md|markdown|json|log|csv|tsv|pdf|png|jpe?g|gif|webp|avif|mp3|wav|mp4|mov|webm|zip)$/i;
const DEVICE_NAME = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])\s*(?:\.|$)/i;

function downloadName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed.startsWith(".") || trimmed.endsWith(".") ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>:"/\\|?*]/u.test(trimmed) || DEVICE_NAME.test(trimmed) ||
      [...trimmed].length > 160 || new TextEncoder().encode(trimmed).length > 251) {
    return "Artifact.bin";
  }
  return PASSIVE_EXTENSION.test(trimmed) ? trimmed : `${trimmed}.bin`;
}

export async function saveCloudArtifact(name: string, content: string): Promise<string | null | undefined> {
  if (content.length > Math.ceil(MAX_BYTES / 3) * 4) throw new Error("This file exceeds 8 MiB.");
  let binary: string;
  try {
    binary = atob(content);
  } catch {
    throw new Error("Invalid file data.");
  }
  if (binary.length > MAX_BYTES) throw new Error("This file exceeds 8 MiB.");
  if (btoa(binary) !== content) throw new Error("Invalid file data.");

  const filename = downloadName(name);
  if ("__TAURI_INTERNALS__" in window) {
    return invoke<string | null>("save_cloud_artifact", { name: filename, content }, LOCAL);
  }

  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/octet-stream" }));
  try {
    const link = window.document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}
