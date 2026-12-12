import type { Document, Effect, EffectKind, Layer, LayerKind, Token } from "./document";
type Page = Document["pages"][number];
type PageEntry = { id: string; page: Page } | { id: string; kind: "divider" };
export const pageIcons: NonNullable<Page["icon"]>[];
export function pageEntries(doc: Document): PageEntry[];
export function movePage(doc: Document, id: string, position: { before?: string; after?: string; index?: number }): Document;
export const tokenDefaults: Record<
  | "Color"
  | "Opacity"
  | "Radius"
  | "Spacing"
  | "Container"
  | "Breakpoint"
  | "Font family"
  | "Font weight"
  | "Font size"
  | "Line height"
  | "Letter spacing",
  string
>;
export const effectTypes: readonly [
  "Fill",
  "Stroke",
  "Outline",
  "Border",
  "Shadow",
  "Inner shadow",
  "Filter",
  "Backdrop filter",
  "Text stroke",
];
export const filterDefaults: Record<string, string>;
export const blendModes: string[];
export function localCssValue(value: string): boolean;
export function flowDisplay(display?: string): "flex" | "grid" | null;
export function pixels(value: string): number;
export function validDash(value: string): boolean;
export function uid(): string;
export function newEffect(kind: EffectKind): Effect;
export function duplicateLayer(doc: Document, options: {
  id: string; count?: number; parent?: string; x?: number; y?: number; offset?: string;
}): { elements: Layer[]; copies: { id: string; idMap: Record<string, string>; effectIds: Record<string, Record<string, string>>; stopIds: Record<string, Record<string, Record<string, string>>> }[] };
export function newLayer(kind: LayerKind, page: string, parent: string | null, x: number, y: number): Layer;
export function readDocument(raw: string): Document;
export function resolve(value: string, tokens: Token[]): string;
export function percent(value: string): string;
export function removeToken(doc: Document, token: Token): Document;
export const presets: Record<string, Record<string, [number, number]>>;
export const reactStarter: string;
export const maxReactSource: number;
export function validReactSource(source: unknown): boolean;
