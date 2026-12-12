import { isAbsolutePath } from "@/lib/paths";
import { useEffect, useMemo, useState } from "react";
import { FileText, Globe, Image, Video } from "lucide-react";
import ImageLightbox, { type LightboxImage } from "@/components/chat/ImageLightbox";
import { openFile } from "@/lib/openWith";
import { openLink } from "@/lib/openLink";
import { fileSrc, invoke, LOCAL } from "@/lib/transport";
import type { AgentEvent, SessionSnapshot } from "@/types/events";
import { useSession } from "@/lib/sessionStore";
import { conversationItems } from "./conversationItems";
import type { Atom } from "./types";

export type LibrarySession = Pick<SessionSnapshot, "events" | "olderBefore">;
const icons = { file: FileText, link: Globe, image: Image, video: Video };
const empty: AgentEvent[] = [];

export default function ConversationLibrary({ atom, session: handed, filter, alphabetical }: {
  /// The Atom's transcript where the store holds none — a demo's.
  atom: Atom; session?: LibrarySession; filter: string; alphabetical: boolean;
}) {
  const session = useSession(atom.sessionId) ?? handed;
  const [history, setHistory] = useState<AgentEvent[] | null>(null);
  const [error, setError] = useState("");
  const [media, setMedia] = useState<LightboxImage | null>(null);
  const needsHistory = !session || session.olderBefore != null;
  useEffect(() => {
    if (!needsHistory) return;
    let live = true;
    setError("");
    void invoke<SessionSnapshot | null>("get_session_by_id", { sessionId: atom.sessionId }, LOCAL).then(
      result => { if (live) setHistory(result?.events ?? empty); },
      reason => { if (live) setError(String(reason)); },
    );
    return () => { live = false; };
  }, [atom.sessionId, needsHistory]);
  const tail = session?.events ?? empty;
  const items = useMemo(() => {
    if (!needsHistory || !history?.length) return conversationItems(tail, atom.folder);
    const ids = new Set(tail.map(event => event.id));
    return conversationItems([...history.filter(event => !ids.has(event.id)), ...tail], atom.folder);
  }, [history, tail, needsHistory, atom.folder]);
  const matches = items.filter(item => (item.label + " " + (item.target.startsWith("data:") ? "" : item.target)).toLocaleLowerCase().includes(filter));
  if (alphabetical) matches.sort((a, b) => a.label.localeCompare(b.label));
  return (
    <section className="grid grid-cols-1 gap-1">
      <h3 className="atom-section-label" title="Conversation">Conversation</h3>
      {error && <p role="alert" className="text-ui text-destructive">{error}</p>}
      {matches.length ? <ul className="atom-library-list">
        {matches.map(item => {
          const Icon = icons[item.kind];
          return <li key={item.target}>
            <button type="button" className="atom-library-row" onClick={event => {
              if (item.kind === "link") openLink(item.target, event);
              else if (item.kind === "file") void openFile(item.target, item.line);
              else setMedia({ src: isAbsolutePath(item.target) ? fileSrc(item.target) : item.target, name: item.label, video: item.kind === "video" });
            }}>
              {item.kind === "image" && isAbsolutePath(item.target)
                ? <img alt="" loading="lazy" src={fileSrc(item.target)} className="size-5 shrink-0 rounded object-cover" />
                : <Icon className="size-4 shrink-0 text-muted-foreground" />}
              <span className="truncate" title={item.label}>{item.label}</span></button>
          </li>;
        })}
      </ul> : !error && <p className="atom-panel-empty">{needsHistory && history === null ? "Loading conversation…" : filter ? "No matching conversation items." : "No shared items yet."}</p>}
      {media && <ImageLightbox images={[media]} index={0} onIndex={() => {}} onClose={() => setMedia(null)} />}
    </section>
  );
}
