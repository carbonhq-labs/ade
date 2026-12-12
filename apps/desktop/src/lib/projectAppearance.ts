import { PROFILE_COLORS, PROFILE_ICONS, type ProfileAppearance } from "@/lib/profileAppearance";
import type { Project } from "@/types/events";

export type ProjectMark = Pick<Project, "icon" | "color">;

export type ProjectAppearance = ProfileAppearance & { image?: string };

const PNG_DATA_URL = "data:image/png;base64,";

/// A custom image carries a preset fallback for clients that cannot display it.
export function projectAppearance(project: ProjectMark): ProjectAppearance {
  const icon = PROFILE_ICONS.find((i) => i === project.icon) ?? "folder";
  const color = PROFILE_COLORS.find((c) => c.id === project.color)?.id ?? "gray";
  return project.icon?.startsWith(PNG_DATA_URL)
    ? { icon, color, image: project.icon }
    : { icon, color };
}

export function projectMark(appearance: ProjectAppearance): ProjectMark {
  return { icon: appearance.image ?? appearance.icon, color: appearance.color };
}

export const PROJECT_IMAGE_TYPES = "image/png,image/jpeg,image/webp";

/// Keep image data small enough to travel in the project list with every client.
export async function readProjectImage(file: File): Promise<string> {
  return readSquareImage(file, 64);
}

export async function readSquareImage(file: File, maxSize: number): Promise<string> {
  if (!PROJECT_IMAGE_TYPES.split(",").includes(file.type)) {
    throw new Error("Choose a PNG, JPEG, or WebP image.");
  }
  if (file.size > 10 * 1024 * 1024) throw new Error("Choose an image under 10 MB.");

  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => { throw new Error("This image could not be opened."); });
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    const size = Math.min(maxSize, side);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("This image could not be prepared.");
    const left = (image.naturalWidth - side) / 2;
    const top = (image.naturalHeight - side) / 2;
    ctx.drawImage(image, left, top, side, side, 0, 0, size, size);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}
