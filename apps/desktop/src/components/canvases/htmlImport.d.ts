import type { Document } from "./document";

export function importHtml(
  doc: Document,
  args: { page?: string | null; parent?: string | null; markup: string; replace?: string | null },
): string[];
