import { useContext, type CSSProperties } from "react";

import { useChatSession } from "@/hooks/useChatSession";
import { AtomConversation } from "@/components/atoms/AtomConversation";
import { isAtomSession } from "@/components/atoms/types";
import { parseAtomReply } from "@/lib/atomReply";
import ClampedBody from "@/components/chat/ClampedBody";
import AnnotationPill from "@/components/chat/AnnotationPill";
import ImageRow from "@/components/chat/ImageRow";
import { inlineMark } from "@/components/chat/InlineMark";
import { imagesOf, type QueuedPrompt } from "@/hooks/useSessions";
import {
  SEGMENT_COLOR,
  highlightSegments,
  splitMention,
  withLineBreaks,
} from "@/lib/highlight";
import { withMcpServers } from "@/lib/mcpMention";
import { commandBrand } from "@/lib/pluginBrand";
import { stripSenderPrefix } from "@/lib/relay";
import { chipLabel } from "@/lib/richText";

/// Prompts queued for after the running turn, which the app is still holding
/// (#402). Each one runs as a turn of its own once the turn before it ends, or
/// goes into the running turn now from its Steer button.
///
/// They render below the transcript rather than inside it, alongside the
/// permission and question cards, for the same reason those do: none of them is
/// persisted, so none can be built from the event log. A queued prompt joins the
/// transcript proper the moment the backend hands it to the CLI, which arrives
/// as an ordinary `user_message` and retires the row drawn here.
///
/// Deliberately the same bubble and the same image row `UserMessage` uses,
/// dimmed rather than restyled — it is the same message a moment early, and
/// giving it its own shape would read as a different kind of thing.
export default function QueuedMessages({
  messages,
  /// Moves one held prompt into the running turn. On fx and ACP agents that
  /// stops the turn, since they take one prompt per turn.
  onSteer,
}: {
  messages: QueuedPrompt[];
  onSteer?: (messageId: string) => void;
}) {
  const atom = useContext(AtomConversation);
  const { cwd } = useChatSession();
  const inAtom = !!atom || isAtomSession({ projectPath: cwd ?? "" }, null);

  if (!messages.length) return null;

  return (
    <div className="flex flex-col items-end gap-1.5">
      {messages.map(({ message, attachments, annotations = [] }, i) => {
        // Same strip the delivered bubble makes: a relayed prompt waits here
        // carrying the line written for the receiving agent, and it must not
        // read one way queued and another way sent.
        const original = stripSenderPrefix(message.text, message.from);
        const reply = inAtom && !message.from ? parseAtomReply(original) : null;
        const body = withLineBreaks(reply?.message ?? original);
        const brand = commandBrand(body);

        return (
          <div key={message.id} className="flex w-full flex-col items-end gap-1">
            {/* Dimmed as one, so what was attached waits at the same strength as
                the sentence it was attached to. The hint is outside it: that is
                the app talking, not the message. */}
            <div className="flex w-full flex-col items-end gap-1.5 opacity-55">
              <ImageRow images={imagesOf(attachments)} variant="sent" />

              <AnnotationPill
                align="end"
                items={annotations.map((a) => ({
                  key: a.id,
                  note: a.note,
                  target: a.target,
                  url: a.url,
                  source: a.source,
                  src: a.crop?.preview ?? null,
                }))}
              />

              {/* Guarded like the delivered bubble's: a prompt can be an
                  attachment and nothing else. */}
              {reply?.quote && <blockquote aria-label="Quoted message" className="atom-quoted-message">{reply.quote}</blockquote>}
              {body && (
                <div
                  className="user-bubble max-w-[85%] rounded-xl bg-card px-3 py-2 text-chat text-card-foreground"
                  // Branded here too, or a Greptile command waits as an ordinary
                  // bubble and turns green the moment it is delivered — which is
                  // the "different kind of thing" this row exists not to be.
                  data-brand={brand ? "" : undefined}
                  style={brand ? ({ "--brand": brand } as CSSProperties) : undefined}
                >
                  {/* Same bubble, same break rule and the same twenty-line
                      clamp — see `ClampedBody` for why a held prompt cannot be
                      bounded differently to the delivered one. */}
                  <ClampedBody>
                    {withMcpServers(highlightSegments(body), message.mcpServers ?? []).map((segment, s) => {
                      // Same marks the delivered bubble draws — see `inlineMark`
                      // for why a queued prompt cannot read differently.
                      const mark = inlineMark(segment, s, !!atom);
                      if (mark) return mark;

                      if (segment.kind === "mention") {
                        const { dir, name } = splitMention(segment.text);
                        return (
                          <span key={s} className={SEGMENT_COLOR.mention}>
                            <span className="opacity-45">{dir}</span>
                            {name}
                          </span>
                        );
                      }
                      return (
                        <span key={s} className={SEGMENT_COLOR[segment.kind]} title={segment.kind === "mcp" ? segment.text : undefined}>
                          {segment.kind === "mcp" ? chipLabel(segment) : segment.text}
                        </span>
                      );
                    })}
                  </ClampedBody>
                </div>
              )}
            </div>

            {/* Steer under every row, since it moves that row alone. Esc only
                under the newest, because Esc takes that one back and a hint on
                every row would promise each of them a key that reaches one. A
                steer already asked for waits on the stop it sent, so it says so
                instead of offering itself again, and offers no Esc: the stop has
                gone out, and taking the prompt back would not take it back. */}
            <span className="flex items-center gap-1.5 pr-1 text-ui text-muted-foreground/60">
              {message.steer ? (
                <span>Steering — stopping this turn</span>
              ) : (
                onSteer && (
                  <button
                    type="button"
                    onClick={() => onSteer(message.id)}
                    className="rounded-sm hover:text-foreground"
                  >
                    Steer
                  </button>
                )
              )}
              {i === messages.length - 1 && !message.steer && (
                <>
                  {onSteer && <span aria-hidden>·</span>}
                  <span>Esc to cancel</span>
                </>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}
