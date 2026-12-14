import { organization } from "@/lib/taskOptions";
import { LOCAL_MACHINE } from "@/lib/platform";
import { useLayoutEffect, useRef, useState } from "react";
import { Folder, Laptop, Server } from "lucide-react";
import ProfileIcon from "@/components/ProfileIcon";
import { basename, relativeTime } from "@/lib/format";
import { projectAppearance } from "@/lib/projectAppearance";
import { splitPath } from "@/lib/transport";
import { cn } from "@/lib/utils";
import type { Project, SessionIndexItem } from "@/types/events";

/// Pixels a sliding title travels per second.
const SLIDE_SPEED = 60;
/// The row's own fade where its hover buttons sit, so the slide stops short of them.
const FADE = 16;

/// A session row's hover card: the whole title, the machine it runs on and
/// when it last moved, then the project it sits in.
export function SessionCard({
  item,
  project,
  server,
}: {
  item: SessionIndexItem;
  project: Project | null;
  /// A remote server's name; `null` is this Mac.
  server: string | null;
}) {
  const labels = organization()[item.sessionId];
  return (
    <div className="flex flex-col py-1">
      <div className="flex min-h-7 items-center gap-2 px-3 text-ui">
        <span className="line-clamp-3 min-w-0 break-words">{item.title}</span>
        {server === null ? (
          <Laptop className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-label={LOCAL_MACHINE} />
        ) : (
          <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
            <Server className="size-4" strokeWidth={1.75} aria-hidden />
            {server}
          </span>
        )}
        <span className="ml-auto shrink-0 pl-4 text-muted-foreground">{relativeTime(item.modified)}</span>
      </div>
      <div className="flex min-h-7 items-center gap-2 px-3 text-ui text-muted-foreground">
        {project ? (
          <ProfileIcon appearance={projectAppearance(project)} className="size-4" />
        ) : (
          <Folder className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
        )}
        <span className="min-w-0 truncate">
          {project ? project.name : basename(splitPath(item.projectPath).path)}
        </span>
      </div>
      {labels && <div className="flex flex-wrap gap-1 px-3 text-xs text-muted-foreground">
        {labels.folders.map(name => <span key={name} className="flex items-center gap-1"><Folder className="size-3" />{name}</span>)}
        {labels.tags.map(name => <span key={"tag-" + name}>#{name}</span>)}
      </div>}
    </div>
  );
}

/// A row's title, truncated at rest. While the row is hovered a title too long
/// for it slides left until its end shows, stopping short of the hover buttons
/// whose width `reserve` names.
export function ScrollingTitle({
  title,
  hovered,
  reserve,
  className,
}: {
  title: string;
  hovered: boolean;
  reserve: number;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shift, setShift] = useState(0);
  // The slide is laid out at rest for a frame before it moves, or the switch
  // to `inline-block` and the transform land together and nothing animates.
  const [moving, setMoving] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    setMoving(false);
    if (!hovered || !el || matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setShift(0);
      return;
    }
    const over = Math.max(0, el.scrollWidth - (el.clientWidth - reserve));
    setShift(over);
    if (!over) return;
    // Two frames: the first runs before the rest layout has painted.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => setMoving(true));
    });
    return () => cancelAnimationFrame(frame);
  }, [hovered, title, reserve]);

  const sliding = shift > 0;
  return (
    <span
      ref={ref}
      className={cn("min-w-0 flex-1 text-ui", sliding ? "overflow-hidden whitespace-nowrap" : "truncate", className)}
      style={
        sliding
          ? {
              maskImage: `linear-gradient(to right, transparent, black ${FADE}px, black calc(100% - ${reserve}px), transparent calc(100% - ${reserve - FADE}px))`,
            }
          : undefined
      }
    >
      {/* Inline at rest, since an inline-block is one atom to `text-overflow`
          and would vanish whole rather than end in an ellipsis. */}
      <span
        className={sliding ? "inline-block" : undefined}
        style={
          sliding && moving
            ? {
                transform: `translateX(${-shift}px)`,
                transition: `transform ${Math.max(0.5, shift / SLIDE_SPEED)}s linear 400ms`,
              }
            : undefined
        }
      >
        {title}
      </span>
    </span>
  );
}
