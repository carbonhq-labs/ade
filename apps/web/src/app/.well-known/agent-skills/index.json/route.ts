import { createHash } from "node:crypto";
import { loadCarbonSkill } from "@/lib/carbon-skill";

export const dynamic = "force-static";

export function GET() {
  const skill = loadCarbonSkill();
  const frontmatter = skill.toString("utf8").match(/^---\r?\n([\s\S]*?)\r?\n---$/m)?.[1];
  const description = frontmatter?.match(/^description: (.+)$/m)?.[1].trim();
  if (!frontmatter || !/^name: carbon$/m.test(frontmatter) || !description || description.length > 1024) {
    throw new Error("Expected the Carbon skill to have name: carbon and a one-line description.");
  }

  return Response.json({
    $schema: "https://schemas.agentskills.io/discovery/0.2.0/schema.json",
    skills: [
      {
        name: "carbon",
        type: "skill-md",
        description,
        url: "/.well-known/agent-skills/carbon/SKILL.md",
        digest: `sha256:${createHash("sha256").update(skill).digest("hex")}`,
      },
    ],
  });
}
