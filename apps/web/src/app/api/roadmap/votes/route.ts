import { VOTABLE_IDS, castVote, readTally, voterId, votesConfigured } from "@/lib/roadmap-votes";

export const dynamic = "force-dynamic";

const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const UNAVAILABLE = { error: "Voting is unavailable right now." };

/// Every votable item's count, and which ones this visitor has voted for.
export async function GET(request: Request) {
  if (!votesConfigured()) return reply(UNAVAILABLE, 503);
  try {
    return reply(await readTally(voterId(request)));
  } catch (error) {
    console.error("roadmap votes: read failed", error);
    return reply(UNAVAILABLE, 503);
  }
}

/// Casts or takes back this visitor's vote: `{ "id": "<art id>", "up": true | false }`.
export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  const host = request.headers.get("host") ?? url.host;
  if ((origin && origin !== `${url.protocol}//${host}`) || request.headers.get("sec-fetch-site") === "cross-site") {
    return reply({ error: "Vote from the Carbon roadmap." }, 403);
  }
  if (!votesConfigured()) return reply(UNAVAILABLE, 503);

  let input: unknown;
  try {
    const body = await request.text();
    if (body.length > 256) return reply({ error: "The vote is too large." }, 413);
    input = JSON.parse(body);
  } catch {
    return reply({ error: "Send the vote as JSON." }, 400);
  }
  const { id, up } = (input ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || !VOTABLE_IDS.includes(id) || typeof up !== "boolean") {
    return reply({ error: "That item takes no votes." }, 400);
  }

  const voter = voterId(request);
  if (!voter) return reply({ error: "Your vote could not be counted." }, 400);
  try {
    return reply({ id, count: await castVote(id, voter, up), voted: up });
  } catch (error) {
    console.error("roadmap votes: write failed", error);
    return reply(UNAVAILABLE, 503);
  }
}
