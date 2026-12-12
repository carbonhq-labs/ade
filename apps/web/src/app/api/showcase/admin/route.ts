import { createHash, timingSafeEqual } from "node:crypto";
import { addProject, deleteProject, getProject, listProjects, saveProject, showcaseConfigured, type Project } from "@/lib/showcase";
import { captureMissing, captureProject, deleteCapture, framable } from "@/lib/showcase-capture";
import { parseSubmission } from "@/lib/showcase-rules";

export const dynamic = "force-dynamic";
// An approval waits on a page loading in a remote browser.
export const maxDuration = 60;

const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const digest = (value: string) => createHash("sha256").update(value).digest();

/// The refusal for a request without the admin token, or nothing when it may pass.
function refuse(request: Request): Response | undefined {
  const token = process.env.SHOWCASE_ADMIN_TOKEN?.trim();
  if (!token || !showcaseConfigured()) return reply({ error: "The showcase admin is not configured." }, 503);
  const sent = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
  if (!timingSafeEqual(digest(sent), digest(token))) return reply({ error: "Wrong token." }, 401);
}

async function listing() {
  return reply({ projects: await listProjects(), missing: captureMissing() });
}

export async function GET(request: Request) {
  const refused = refuse(request);
  if (refused) return refused;
  try {
    return await listing();
  } catch (error) {
    console.error("showcase admin: read failed", error);
    return reply({ error: "The store could not be read." }, 503);
  }
}

/// One change to one project: `{ "action": …, "id": … }`. `approve` and
/// `recapture` take the screenshot; `edit` carries `name`, `credit` and `frame`;
/// `add` takes no id and carries `url`, `name` and `credit`, filing it as pending.
export async function POST(request: Request) {
  const refused = refuse(request);
  if (refused) return refused;

  let input: Record<string, unknown>;
  try {
    input = (await request.json()) as Record<string, unknown>;
  } catch {
    return reply({ error: "Send the change as JSON." }, 400);
  }
  const { action, id } = input;
  if (action === "add") {
    const submission = parseSubmission(input);
    if (typeof submission === "string") return reply({ error: submission }, 400);
    try {
      const result = await addProject(submission);
      return "error" in result ? reply({ error: result.error }, result.status) : await listing();
    } catch (error) {
      console.error("showcase admin: add failed", error);
      return reply({ error: "The store could not be written." }, 503);
    }
  }
  if (typeof id !== "string") return reply({ error: "Name a project." }, 400);

  try {
    const project = await getProject(id);
    if (!project) return reply({ error: "That project is gone." }, 404);

    if (action === "approve" || action === "recapture") {
      const missing = captureMissing();
      if (missing.length) return reply({ error: `Capture needs ${missing.join(", ")}.` }, 503);
      const [shot, frame] = await Promise.all([captureProject(project.id, project.url), framable(project.url)]);
      const old = project.imageKey;
      const next: Project = { ...project, ...shot, frame, status: "approved", approved: project.approved ?? Date.now() };
      await saveProject(next);
      if (old) await deleteCapture(old).catch((error) => console.error("showcase admin: old capture kept", error));
    } else if (action === "remove") {
      await deleteProject(project.id);
      if (project.imageKey) {
        await deleteCapture(project.imageKey).catch((error) => console.error("showcase admin: capture kept", error));
      }
    } else if (action === "edit") {
      const edited = parseSubmission({ url: project.url, name: input.name ?? project.name, credit: input.credit ?? project.credit });
      if (typeof edited === "string") return reply({ error: edited }, 400);
      const { credit: _dropped, ...rest } = project;
      await saveProject({ ...rest, ...edited, frame: typeof input.frame === "boolean" ? input.frame : project.frame });
    } else {
      return reply({ error: "Unknown action." }, 400);
    }
    return await listing();
  } catch (error) {
    console.error("showcase admin: change failed", error);
    return reply({ error: error instanceof Error ? error.message : "The change failed." }, 502);
  }
}
