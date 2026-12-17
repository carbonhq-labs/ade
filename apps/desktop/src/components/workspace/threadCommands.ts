export const categories = ["All", "Atoms", "Threads", "Pull requests", "Automations", "Files", "Actions", "Settings"] as const;
export type Category = typeof categories[number];

export function filterCommands<T extends { group: Exclude<Category, "All"> | "This thread"; label: string; keywords?: string }>(
  items: T[], category: Category, query: string,
) {
  const terms = query.toLowerCase().trim().split(/\s+/);
  const groups = new Map<string, { direct: T[]; related: T[] }>();
  for (const item of items) {
    const section = item.group === "This thread" ? "Actions" : item.group;
    if (category !== "All" && category !== section) continue;
    const label = item.label.toLowerCase();
    const text = [section, label, item.keywords].join(" ").toLowerCase();
    if (!terms.every(term => text.includes(term))) continue;
    const group = groups.get(item.group) ?? { direct: [], related: [] };
    if (terms.every(term => label.includes(term))) group.direct.push(item);
    else group.related.push(item);
    groups.set(item.group, group);
  }
  return Array.from(groups.values()).flatMap(group => [...group.direct, ...group.related]);
}
