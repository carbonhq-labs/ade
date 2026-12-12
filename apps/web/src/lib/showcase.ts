import { randomUUID } from "node:crypto";
import { SITE } from "@/lib/links";
import type { Submission } from "@/lib/showcase-rules";
import { pipeline, upstash } from "@/lib/upstash";

export type Project = {
  id: string;
  url: string;
  name: string;
  credit?: string;
  status: "pending" | "approved";
  created: number;
  approved?: number;
  /// The screenshot's public address, and its object key in the bucket.
  image?: string;
  imageKey?: string;
  /// Whether the opened view may load the live site in a frame.
  frame?: boolean;
};

/// What the page draws: an approved project with its screenshot.
export type Card = Pick<Project, "id" | "url" | "name" | "credit"> & { image: string; frame: boolean };

/// Always on the page, so the grid is never empty and never waits on the store.
export const SEED: Card[] = [
  { id: "carbon", url: SITE, name: "Carbon", credit: "carbonhq", image: "/showcase/carbon.jpg", frame: false },
];

const KEY = "showcase:projects";
const MAX_PENDING = 200;
const PER_VISITOR_PER_DAY = 3;

export function showcaseConfigured() {
  return upstash() !== undefined;
}

export async function listProjects(): Promise<Project[]> {
  const [flat] = (await pipeline([["HGETALL", KEY]])) as [string[] | null];
  const projects: Project[] = [];
  for (let i = 1; i < (flat?.length ?? 0); i += 2) {
    try {
      projects.push(JSON.parse(flat![i]) as Project);
    } catch {
      // One unreadable entry must not cost the page the rest.
    }
  }
  return projects.sort((a, b) => a.created - b.created);
}

export async function getProject(id: string): Promise<Project | undefined> {
  const [raw] = (await pipeline([["HGET", KEY, id]])) as [string | null];
  return raw ? (JSON.parse(raw) as Project) : undefined;
}

export async function saveProject(project: Project) {
  await pipeline([["HSET", KEY, project.id, JSON.stringify(project)]]);
}

export async function deleteProject(id: string) {
  await pipeline([["HDEL", KEY, id]]);
}

/// The approved projects, oldest approval first, after the seed.
export async function listCards(): Promise<Card[]> {
  const approved = (await listProjects())
    .filter((project) => project.status === "approved" && project.image)
    .sort((a, b) => (a.approved ?? 0) - (b.approved ?? 0))
    .map(({ id, url, name, credit, image, frame }) => ({ id, url, name, credit, image: image!, frame: frame === true }));
  return [...SEED, ...approved];
}

/// Files a submission as pending, or answers why it was not taken.
export async function submitProject(
  submission: Submission,
  visitor: string,
): Promise<{ ok: true } | { error: string; status: number }> {
  const existing = await listProjects();
  if (taken(submission.url, existing)) return { error: "That project has already been submitted.", status: 409 };
  if (existing.filter((project) => project.status === "pending").length >= MAX_PENDING) {
    return { error: "Submissions are paused while we catch up. Try again later.", status: 503 };
  }
  const rate = `showcase:rate:${visitor}`;
  const [count] = await pipeline([["INCR", rate], ["EXPIRE", rate, 86400, "NX"]]);
  if (Number(count) > PER_VISITOR_PER_DAY) {
    return { error: "That is enough for today. Try again tomorrow.", status: 429 };
  }
  await savePending(submission);
  return { ok: true };
}

/// Files a project the admin typed in as pending. No cap or rate limit: the
/// token already says who is asking.
export async function addProject(submission: Submission): Promise<{ ok: true } | { error: string; status: number }> {
  if (taken(submission.url, await listProjects())) return { error: "That project is already in the showcase.", status: 409 };
  await savePending(submission);
  return { ok: true };
}

const taken = (url: string, existing: Project[]) =>
  SEED.some((card) => card.url === url) || existing.some((project) => project.url === url);

const savePending = (submission: Submission) =>
  saveProject({ ...submission, id: randomUUID().replace(/-/g, "").slice(0, 12), status: "pending", created: Date.now() });
