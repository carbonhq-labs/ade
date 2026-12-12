import { voterId } from "@/lib/roadmap-votes";
import { SEED, listCards, showcaseConfigured, submitProject } from "@/lib/showcase";
import { parseSubmission } from "@/lib/showcase-rules";

export const dynamic = "force-dynamic";

const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const UNAVAILABLE = { error: "Submissions are unavailable right now." };

/// The approved projects, and whether the page should offer the form.
export async function GET() {
  if (!showcaseConfigured()) return reply({ projects: SEED, open: false });
  try {
    return reply({ projects: await listCards(), open: true });
  } catch (error) {
    console.error("showcase: read failed", error);
    return reply({ projects: SEED, open: false });
  }
}

/// Files a project as pending: `{ "url": "…", "name": "…", "credit": "…" }`.
export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  if ((origin && origin !== `${url.protocol}//${host}`) || request.headers.get("sec-fetch-site") === "cross-site") {
    return reply({ error: "Submit from the Carbon showcase." }, 403);
  }
  if (!showcaseConfigured()) return reply(UNAVAILABLE, 503);

  let input: unknown;
  try {
    const body = await request.text();
    if (body.length > 1024) return reply({ error: "The submission is too large." }, 413);
    input = JSON.parse(body);
  } catch {
    return reply({ error: "Send the submission as JSON." }, 400);
  }
  const submission = parseSubmission(input);
  if (typeof submission === "string") return reply({ error: submission }, 400);

  const visitor = voterId(request);
  if (!visitor) return reply(UNAVAILABLE, 400);
  try {
    const result = await submitProject(submission, visitor);
    return "error" in result ? reply({ error: result.error }, result.status) : reply({ ok: true });
  } catch (error) {
    console.error("showcase: submit failed", error);
    return reply(UNAVAILABLE, 503);
  }
}
