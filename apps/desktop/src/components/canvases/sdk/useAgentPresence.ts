import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { acpLabel, findAcpAgent, isAcp, loadAcpAgents } from "@/lib/acpAgents";
import { invoke, serverOfPath } from "@/lib/transport";
import type { Harness, SessionIndexItem } from "@/types/events";
import type { Document } from "../document";
import type { CanvasSdkApi } from "./parts";
import { arrivalPlan, draftChanges, type Visit } from "./presence";
import type { Agent } from "./primitive";

/** A cursor's name wants to be short, so these are the agents' first names, not `Harness::label`. */
const AGENTS: Record<Harness, Agent> = {
  claude_code: { name: "Claude", color: "#d97757" },
  codex: { name: "Codex", color: "#10a37f" },
  vibe: { name: "Vibe", color: "#e56a18" },
  grok: { name: "Grok", color: "#5b6ee1" },
  pi: { name: "pi", color: "#7c3aed" },
  fx: { name: "fx", color: "#0ea5e9" },
};
/** A draft whose owner is not a session this server lists, like one made with `preview --session`. */
const SOMEONE: Agent = { name: "Agent", color: "#6b7280" };
/** Before the lookup answers: no name, so nothing claims the draft is someone it may not be. */
const LOOKING: Agent = { name: "", color: SOMEONE.color };

/** Who is drafting: the agent of the session that owns the preview, looked up once per owner. */
export function usePreviewAgent(owner: string | null, project: string): Agent | null {
  const [identity, setIdentity] = useState<{ owner: string; agent: Agent } | null>(null);
  const server = serverOfPath(project);
  useEffect(() => {
    if (!owner) return;
    let current = true;
    void invoke<SessionIndexItem[]>("list_session_index_items", { archived: false }, server)
      .then((all) => all?.find((i) => i.sessionId === owner)?.harness ?? null)
      .then(async (harness) => {
        if (!harness) return SOMEONE;
        if (!isAcp(harness)) return AGENTS[harness] ?? SOMEONE;
        if (!findAcpAgent(harness, server)) await loadAcpAgents(false, server);
        return { name: acpLabel(harness, server), color: SOMEONE.color };
      })
      .catch(() => SOMEONE)
      .then((agent) => {
        if (current) setIdentity({ owner, agent });
      });
    return () => {
      current = false;
    };
  }, [owner, server]);
  if (!owner) return null;
  return identity?.owner === owner ? identity.agent : LOOKING;
}

/**
 * The same draft object for as long as the draft says the same thing. The session parses a
 * preview afresh on every read, and it reads on every window focus; handed on as it comes,
 * each read would look like a new document to the editor.
 */
export function useSteadyDraft(preview: Document | null): Document | null {
  const kept = useRef<{ raw: string; doc: Document } | null>(null);
  return useMemo(() => {
    if (!preview) return (kept.current = null);
    const raw = JSON.stringify(preview);
    if (kept.current?.raw !== raw) kept.current = { raw, doc: preview };
    return kept.current.doc;
  }, [preview]);
}

/**
 * Plays an agent's drafts onto the board. Each new draft is compared with the last: what it
 * added arrives as skeletons, the cursor visits what it touched in paint order, and each
 * skeleton fills in as the cursor moves on. When the draft ends, saved or dropped, the agent leaves.
 */
export function useAgentPresence(api: MutableRefObject<CanvasSdkApi | null>, doc: Document | null, draft: Document | null, owner: string | null, agent: Agent | null) {
  const seen = useRef<{ owner: string | null; draft: Document } | null>(null);
  const playback = useRef<{ visits: Visit[]; index: number }>({ visits: [], index: 0 });
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const frame = useRef(0);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const who = agent ?? SOMEONE;

  useLayoutEffect(() => {
    const editor = api.current;
    if (!editor || !doc) return;
    const visit = () => {
      const plan = playback.current;
      const skipped: string[] = [];
      let target: string | null = null;
      while (plan.index < plan.visits.length) {
        const next = plan.visits[plan.index];
        target = next.id;
        if (editor.frameOf(target)) {
          timer.current = setTimeout(() => {
            // A newer draft may have moved this frame's reveal to a later child.
            const current = playback.current;
            editor.agent.done(current.visits[current.index++].reveal);
            timer.current = undefined;
            visit();
          }, next.dwell);
          break;
        }
        for (const id of next.reveal) skipped.push(id);
        plan.index++;
      }
      editor.agent.done(skipped);
      if (target) editor.agent.target(target);
    };

    if (!draft || seen.current?.owner !== owner) {
      clearTimeout(timer.current);
      cancelAnimationFrame(frame.current);
      timer.current = undefined;
      frame.current = 0;
      playback.current = { visits: [], index: 0 };
      if (!draft) {
        if (seen.current) {
          editor.agent.done(editor.building());
          leaving.current = setTimeout(() => editor.agent.stop(), 500);
        }
        seen.current = null;
        return;
      }
      seen.current = null;
    }
    clearTimeout(leaving.current);
    if (!seen.current) editor.agent.start(who);
    if (seen.current?.draft === draft) return;
    const { added, changed } = draftChanges(seen.current?.draft ?? doc, draft);
    seen.current = { draft, owner };
    editor.agent.arrive(added);
    const { visits, index } = playback.current;
    const pending = visits.slice(index);
    const next = arrivalPlan(draft, added, changed, pending);
    playback.current = { visits: next, index: 0 };
    if (timer.current && pending[0]?.id !== next[0]?.id) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
    if (next.length && !timer.current && !frame.current)
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        visit();
      });
  }, [api, doc, draft, owner, who]);

  useLayoutEffect(() => {
    if (seen.current) api.current?.agent.identify(who);
  }, [api, who]);

  // Leaving mid-draft must not strand skeletons: reopening starts the draft over from the document.
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      clearTimeout(leaving.current);
      cancelAnimationFrame(frame.current);
      timer.current = undefined;
      frame.current = 0;
      playback.current = { visits: [], index: 0 };
      seen.current = null;
      api.current?.agent.stop();
    },
    [api],
  );
}
