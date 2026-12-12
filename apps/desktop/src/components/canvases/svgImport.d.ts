import type { Layer } from "./document";
export function importSvg(
  markup: string,
  placement: { page: string; parent?: string | null; x?: number; y?: number },
  tokenPaint?: (value?: string, opacity?: string) => string | undefined,
  inherited?: Record<string, string>,
): { layers: Layer[]; root: string; dropped: string[] };
