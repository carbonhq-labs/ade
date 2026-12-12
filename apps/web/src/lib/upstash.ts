/// Upstash's REST endpoint, under the names the Vercel Marketplace or Upstash's own console give it.
export function upstash() {
  const url = (process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  return url && token ? { url: url.replace(/\/$/, ""), token } : undefined;
}

/// Runs the commands in one round trip and answers each one's result, in order.
export async function pipeline(commands: (string | number)[][]): Promise<unknown[]> {
  const redis = upstash();
  if (!redis) throw new Error("No Upstash store is configured.");
  const response = await fetch(`${redis.url}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${redis.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(commands),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Upstash answered ${response.status}.`);
  const replies = (await response.json()) as { result?: unknown; error?: string }[];
  const failed = replies.find((reply) => reply.error);
  if (failed) throw new Error(`Upstash refused a command: ${failed.error}`);
  return replies.map((reply) => reply.result);
}
