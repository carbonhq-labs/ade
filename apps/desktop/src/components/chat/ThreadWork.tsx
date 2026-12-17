import { Fragment, useState, type ReactNode } from "react";
import { useChatSession } from "@/hooks/useChatSession";
import { useNow } from "@/hooks/useNow";
import { elapsedWords } from "@/lib/format";
import { isToolGroup, type WorkItem } from "@/lib/transcript";
import { ThreadActivity } from "../workspace/ThreadActivity";

const tailSize = 7;

function Clock({ start }: { start: number }) {
  const now = useNow(true);
  return <span role="timer" aria-live="off">{elapsedWords(now - start).replace(/m 0s$/, "m")}</span>;
}

export function ThreadWork({ items, start, end, live, summary = "Worked", render, preview, media }: {
  items: WorkItem[];
  start: number;
  end?: number;
  live: boolean;
  summary?: string;
  render: (item: WorkItem, expanded: boolean) => ReactNode;
  preview?: (expanded: boolean) => ReactNode;
  media?: ReactNode;
}) {
  const { sessionId } = useChatSession();
  const [open, setOpen] = useState(false);
  const visible = open ? items : live ? items.slice(preview ? 1 - tailSize : -tailSize) : [];
  const duration = live ? <Clock start={start}/> :
    end != null && end >= start ? elapsedWords(end - start).replace(/m 0s$/, "m") : null;
  return <>
    <section className="thread-work">
      <button type="button" className="work-toggle" aria-expanded={open}
        disabled={!items.length && !preview} onClick={() => setOpen(!open)}>
        <span className={live ? "thread-shine" : ""}>
          {live ? "Working" : summary}
          {Number.isFinite(start) && duration && <> for {duration}</>}
        </span>
        {live && <ThreadActivity sessionId={sessionId}/>}
      </button>
      {(visible.length > 0 || preview) && <div className={open ? "activity-history" : "activity-tail"}>
        {visible.map(item => <Fragment key={isToolGroup(item) ? item.key : item.id}>{render(item, open)}</Fragment>)}
        {preview?.(open)}
      </div>}
    </section>
    {!open && media}
  </>;
}
