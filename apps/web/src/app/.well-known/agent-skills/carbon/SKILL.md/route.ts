import { loadCarbonSkill } from "@/lib/carbon-skill";

export const dynamic = "force-static";

export function GET() {
  return new Response(new Uint8Array(loadCarbonSkill()), {
    headers: {
      "Content-Type": 'text/markdown; charset=utf-8; profile="urn:air:agent-skills"',
      "Access-Control-Allow-Origin": "*",
    },
  });
}
