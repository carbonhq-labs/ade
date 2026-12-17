import type { Filters } from "./templates";
import { boardCadence, scheduleSummary, type Automation } from "./types";

export function automationStatus({ enabled, spec, nextRun }: Automation) {
  if (!enabled) return "Paused";
  return spec.board || nextRun ? "Active" : "Finished";
}

export function filterAutomations(
  items: Automation[],
  filters: Filters,
  projects: { name: string; path: string }[],
  scoped: boolean,
) {
  const query = filters.query.trim().toLowerCase();
  const names = new Map(projects.map(p => [p.path, p.name]));
  return items.filter(item => {
    const { spec } = item;
    if (scoped && !names.has(spec.project)) return false;
    if (filters.project && filters.project !== spec.project) return false;
    if (filters.status && filters.status !== automationStatus(item)) return false;
    const source = spec.board ? "Board" : "Schedule";
    if (filters.view === "Scheduled" && spec.board) return false;
    if (filters.view === "Board" && !spec.board) return false;
    if (filters.source && filters.source !== source) return false;
    if (!query) return true;
    const trigger = spec.board ? boardCadence(spec.board) : scheduleSummary(spec.schedule);
    return [spec.name, spec.project, names.get(spec.project), spec.prompt, source, trigger]
      .join(" ").toLowerCase().includes(query);
  });
}
