import { useSyncExternalStore } from "react";

import { readLocalStorage, writeLocalStorage } from "@/hooks/useLocalStorage";
import { channel } from "@/lib/channel";
import { invoke } from "@/lib/transport";

export const DEFAULT_FONT_STACK = "'Carbon Sans Variable', var(--carbon-sans-cjk), sans-serif";

const JP = '"Carbon Sans JP", "Carbon Sans SC", "Carbon Sans TC"';
const SC = '"Carbon Sans SC", "Carbon Sans TC", "Carbon Sans JP"';
const TC = '"Carbon Sans TC", "Carbon Sans SC", "Carbon Sans JP"';

export const MAIN_FONT_KEY = "ade.mainFont";

type FontState = {
  selected: string | null;
  families: string[] | null;
  error: string | null;
};

const changed = channel<void>();
let state: FontState | null = null;
let pending: Promise<void> | null = null;

export function coerceFont(value: unknown): string | null {
  return typeof value === "string" && value.trim() && !/[\u0000-\u001f\u007f]/.test(value)
    ? value
    : null;
}

/// A quoted family cannot turn a font named like a CSS keyword into a generic font.
export function fontStack(family: string): string {
  return `${JSON.stringify(family)}, ${DEFAULT_FONT_STACK}`;
}

/// Japanese and Chinese share code points but not shapes, so text with no
/// language tag takes the shapes of the reader's first CJK language.
export function cjkFonts(languages: readonly string[]): string {
  for (const language of languages) {
    const tag = language.toLowerCase();
    if (tag === "ja" || tag.startsWith("ja-")) return JP;
    if (tag === "zh" || tag.startsWith("zh-")) return /^zh-(hant|tw|hk|mo)\b/.test(tag) ? TC : SC;
  }
  return SC;
}

function store(): FontState {
  state ??= {
    selected: coerceFont(readLocalStorage<unknown>(MAIN_FONT_KEY, null)),
    families: null,
    error: null,
  };
  return state;
}

function apply() {
  const { selected, families, error } = store();
  const available = selected && !error && (families === null || families.includes(selected));
  // App.css adds the CJK families and the generic after this, where :lang() can reorder them.
  if (available) document.documentElement.style.setProperty("--app-font", `${JSON.stringify(selected)}, 'Carbon Sans Variable'`);
  else document.documentElement.style.removeProperty("--app-font");
}

/// Applies the saved family before React draws, with Carbon Sans as a fallback if it was removed.
export function applyStoredFont(): void {
  const languages = typeof navigator === "undefined" ? [] : (navigator.languages ?? []);
  document.documentElement.style.setProperty("--carbon-sans-cjk", cjkFonts(languages));
  apply();
}

/// Re-reads on focus and picker open so installs and removals need no restart.
export function refreshFonts(): Promise<void> {
  pending ??= invoke<string[]>("list_font_families")
    .then((families) => {
      state = { ...store(), families, error: null };
    })
    .catch(() => {
      state = { ...store(), error: "Couldn’t load installed fonts. Carbon is using Carbon Sans." };
    })
    .finally(() => {
      pending = null;
      apply();
      changed.emit();
    });
  return pending;
}

/// Saves a device preference and applies it without waiting for a restart.
export function setMainFont(selected: string | null): void {
  const current = store();
  if (selected !== null && !current.families?.includes(selected)) return;
  state = { ...current, selected };
  writeLocalStorage(MAIN_FONT_KEY, selected);
  apply();
  changed.emit();
}

export function useMainFont() {
  return useSyncExternalStore(changed.subscribe, store, store);
}
