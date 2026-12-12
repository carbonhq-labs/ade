import { createHash } from "node:crypto";
import { cloudflareSelf } from "@/lib/self-fetch";
import { pipeline, upstash } from "@/lib/upstash";
import { THEMES, VOTABLE } from "@/app/roadmap/items";

/// Vote ids are each item's art id: unique across the roadmap, and steadier than its title.
export const VOTABLE_IDS: readonly string[] = THEMES.flatMap((theme) =>
  theme.items.filter((item) => VOTABLE.has(item.status)).map((item) => item.art),
);

export type Tally = { counts: Record<string, number>; voted: string[] };

export function votesConfigured() {
  return upstash() !== undefined;
}

const key = (id: string) => `roadmap:votes:${id}`;

/// Who is voting, as a hash: the raw address is never stored. Each host is
/// asked for the header only it can set, since a client can send the other's.
/// An IPv6 address keeps its /64, which one household's devices share and
/// privacy extensions rotate within, so rotating it buys no extra votes.
export function voterId(request: Request): string | undefined {
  const headers = request.headers;
  const address = cloudflareSelf()
    ? headers.get("cf-connecting-ip")
    : (headers.get("x-real-ip") ?? headers.get("x-forwarded-for")?.split(",")[0]);
  const ip = address?.trim();
  if (!ip) return undefined;
  const network = ip.includes(":") ? ip.split(":").slice(0, 4).join(":") : ip;
  // The store's token salts the hash, so the stored ids cannot be reversed by
  // hashing every IPv4 address. Rotating the token lets everyone vote once more.
  return createHash("sha256").update(`${upstash()?.token ?? ""}:${network}`).digest("hex").slice(0, 32);
}

/// Every votable item's count, and which of them this voter has voted for.
export async function readTally(voter: string | undefined): Promise<Tally> {
  const commands = VOTABLE_IDS.flatMap((id) => [
    ["SCARD", key(id)],
    ...(voter ? [["SISMEMBER", key(id), voter]] : []),
  ]);
  const replies = await pipeline(commands);
  const stride = voter ? 2 : 1;
  const counts: Record<string, number> = {};
  const voted: string[] = [];
  VOTABLE_IDS.forEach((id, index) => {
    counts[id] = Number(replies[index * stride]) || 0;
    if (voter && Number(replies[index * stride + 1]) === 1) voted.push(id);
  });
  return { counts, voted };
}

/// Adds or takes back one voter's vote. A set holds each voter once, so a
/// repeated vote changes nothing; the answer is the item's count afterwards.
export async function castVote(id: string, voter: string, up: boolean): Promise<number> {
  const [, count] = await pipeline([[up ? "SADD" : "SREM", key(id), voter], ["SCARD", key(id)]]);
  return Number(count) || 0;
}
