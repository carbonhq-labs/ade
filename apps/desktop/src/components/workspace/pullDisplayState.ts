export function changeDisplay() {
  return {
    split: false, blue: false, wrap: false, summaryOpen: true, commit: "all",
    collapsed: new Set<string>(), reviewed: new Set<string>(), sections: new Set<string>(), source: new Set<string>(),
  };
}

export type Display = ReturnType<typeof changeDisplay>;

export function toggleReview(display: Display, path: string, section: boolean) {
  const set = section ? display.sections : display.reviewed;
  if (set.has(path)) {
    set.delete(path);
    display.collapsed.delete(path);
  } else {
    set.add(path);
    display.collapsed.add(path);
  }
}
