import { readFileSync } from "node:fs";
import path from "node:path";

/// The site and CLI publish the same skill bytes.
export function loadCarbonSkill() {
  return readFileSync(path.join(process.cwd(), "../cli/skill/SKILL.md"));
}
