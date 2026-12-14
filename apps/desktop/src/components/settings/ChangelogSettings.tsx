import { useCallback, useEffect, useState, type ReactNode } from "react";

import { ChevronUpGlyph18, CircleArrowUpGlyph18, SparkleGlyph18, WrenchGlyph18 } from "@/components/icons/nucleo";
import { openUrl } from "@tauri-apps/plugin-opener";

import { Button } from "@/components/ui/button";
import Spinner from "@/components/ui/spinner";
import {
  fetchChangelog,
  forChannel,
  lastChangelog,
  type ChangelogItem,
  type Contributor,
  type Release,
} from "@/lib/changelog";
import { cn } from "@/lib/utils";
import type { UpdateChannel } from "@/types/events";

/// Each kind's mark and colour. Tokens, not literals, so both modes keep them
/// readable; yellow and red stay out, meaning "wants you" and "failed".
const CATEGORY = {
  new: { label: "New", Icon: SparkleGlyph18, color: "text-accent-add" },
  improved: { label: "Improved", Icon: CircleArrowUpGlyph18, color: "text-accent-mention" },
  fixed: { label: "Fixed", Icon: WrenchGlyph18, color: "text-accent-issue" },
} as const;

/// Code, bold and links — the only marks a changelog line uses. Not
/// `Markdown`: a Streamdown per item is a few hundred of them on one tab.
function inline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\))/g).map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`"))
      return (
        <code key={i} className="rounded bg-muted px-1 font-mono text-[0.9em]">
          {part.slice(1, -1)}
        </code>
      );
    if (part.startsWith("**") && part.endsWith("**"))
      return (
        <strong key={i} className="font-medium text-foreground">
          {part.slice(2, -2)}
        </strong>
      );
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (link)
      return (
        <button
          key={i}
          type="button"
          onClick={() => void openUrl(link[2])}
          className="cursor-pointer text-foreground underline underline-offset-4"
        >
          {link[1]}
        </button>
      );
    return part;
  });
}

function Item({ item }: { item: ChangelogItem }) {
  return (
    <li className="flex gap-2.5">
      {/* Hung on the first line's own height, so wrapped text lines up with
          the text rather than with the marker. */}
      <span aria-hidden className="flex h-[1lh] shrink-0 items-center">
        <span className="size-[5px] rounded-full bg-muted-foreground/60" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        {item.title && <p className="font-medium text-foreground">{inline(item.title)}</p>}
        {item.body.split("\n\n").map((p, i) => p && <p key={i}>{inline(p)}</p>)}
        {item.media.map((m) =>
          m.kind === "video" ? (
            <video
              key={m.url}
              src={m.url}
              aria-label={m.alt || undefined}
              controls
              playsInline
              preload="metadata"
              className="mt-1 w-full rounded-lg border border-border"
            />
          ) : (
            <img
              key={m.url}
              src={m.url}
              alt={m.alt}
              loading="lazy"
              className="mt-1 w-full rounded-lg border border-border"
            />
          ),
        )}
        {item.votes && (
          <button
            type="button"
            onClick={() => void openUrl(`${ROADMAP}#${item.votes!.roadmap}`)}
            className="flex w-fit cursor-pointer items-center gap-1 text-ui text-muted-foreground hover:text-foreground"
          >
            <ChevronUpGlyph18 className="size-3.5" aria-hidden />
            {item.votes.count} {item.votes.count === 1 ? "voter" : "voters"} on the roadmap
          </button>
        )}
      </div>
    </li>
  );
}

const ROADMAP = "https://carbonhq.sh/roadmap";

/// A handle shows its GitHub avatar and opens the profile; a plain name,
/// someone credited by hand with no account, is text.
function Person({ person }: { person: Contributor }) {
  const chip = "flex h-6 items-center gap-1.5 rounded-full border border-border pr-2.5 text-ui";
  if (!person.github) return <li className={cn(chip, "pl-2.5")}>{person.name}</li>;
  const login = person.github;
  return (
    <li>
      <button
        type="button"
        onClick={() => void openUrl(`https://github.com/${login}`)}
        className={cn(chip, "cursor-pointer pl-0.5 hover:text-foreground")}
      >
        <img
          src={`https://github.com/${login}.png?size=40`}
          alt=""
          loading="lazy"
          className="size-5 rounded-full bg-muted"
        />
        @{login}
      </button>
    </li>
  );
}

function formatDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

/// Every release, newest first, as carbonhq.sh/changelog draws it. The beta
/// channel sees betas too.
export default function ChangelogSettings({ channel }: { channel: UpdateChannel }) {
  const [releases, setReleases] = useState<Release[] | null>(lastChangelog);
  const [failed, setFailed] = useState(false);

  // A failed refresh leaves a copy already on screen rather than replacing it.
  const load = useCallback(() => {
    setFailed(false);
    fetchChangelog().then(setReleases, () => setFailed(lastChangelog() === null));
  }, []);
  useEffect(load, [load]);

  if (failed)
    return (
      <div className="settings-card flex items-center gap-3 p-4 text-ui text-muted-foreground">
        Couldn't load the changelog.
        <Button variant="outline" size="sm" onClick={load}>
          Try again
        </Button>
      </div>
    );
  if (!releases) return <Spinner className="size-4 text-muted-foreground" />;

  return (
    <div className="settings-stack">
      {forChannel(releases, channel)
        .filter((r) => r.sections.length > 0)
        .map((r) => (
          <article key={r.version} className="settings-section">
            <header className="flex items-baseline gap-2 text-ui">
              <h2 className="font-medium text-foreground">{r.version}</h2>
              {r.date && (
                <time dateTime={r.date} className="text-muted-foreground">
                  {formatDate(r.date)}
                </time>
              )}
            </header>
            <div className="settings-card settings-rows">
            {r.sections.map((s) => {
              const { label, Icon, color } = CATEGORY[s.kind];
              return (
                <section key={s.kind} className="flex flex-col gap-2">
                  <h3 className={cn("flex items-center gap-1.5 text-ui font-medium", color)}>
                    <Icon className="size-3.5" aria-hidden />
                    {label}
                  </h3>
                  <ul className="flex flex-col gap-3 text-chat leading-relaxed text-muted-foreground">
                    {s.items.map((item, i) => (
                      <Item key={i} item={item} />
                    ))}
                  </ul>
                </section>
              );
            })}
            {r.contributors && r.contributors.length > 0 && (
              <section className="flex flex-col gap-2">
                <h3 className="text-ui font-medium text-foreground">Contributors</h3>
                <ul className="flex flex-wrap gap-1.5 text-muted-foreground">
                  {r.contributors.map((person) => (
                    <Person key={person.name} person={person} />
                  ))}
                </ul>
              </section>
            )}
            </div>
          </article>
        ))}
    </div>
  );
}
