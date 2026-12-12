export const GENERATION_DISCLOSURE = "This starts a normal task with the selected agent, using its usual tools and permissions in this project, just as if you started it yourself. The agent’s plan usage or connected provider charges apply.";

/** A successful preflight alone never counts as a submitted or saved image. */
export async function submitCanvasGeneration(
  preflight: () => Promise<{ status: string; prompt: string }>,
  send: (text: string) => Promise<string>,
) {
  const ready = await preflight();
  if (ready.status !== "ready" || !ready.prompt?.trim())
    throw Error("The server did not prepare a generation task. Update Carbon before retrying.");
  const sessionId = await send(ready.prompt);
  if (!sessionId?.trim())
    throw Error("The agent task may have started, but its destination is unknown. Inspect the conversation before retrying.");
  return { status: "submitted", submitted: true, saved: false, sessionId };
}
