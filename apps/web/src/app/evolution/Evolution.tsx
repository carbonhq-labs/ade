"use client";

import { ArrowLeft, ArrowRight, ArrowUpRight, Maximize, Minimize, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { DownloadButton } from "@/components/DownloadButton";
import { Newsletter } from "@/components/home/Newsletter";
import { OrbMark, Wordmark } from "@/components/Wordmark";
import { SITE } from "@/lib/links";
import {
  agentReady, carbonSans, changelogRoadmap, chapters, dayOf, DAYS, DISCORD, END_DATE, films, formatDay,
  livePages, marks, sansPosters, shareCards, showcase, siteDesign, START, START_DATE, website,
} from "./data";
import { ChapterSlide, Compare, DiscordLogo, FilmGallery, FontSpecimen, PosterWall, ScaledFrame, Timeline } from "./Parts";
import styles from "./evolution.module.css";

export type ReleaseCard = { version: string; date: string; highlights: string[] };
type Email = { label: string; html: string };
type Stop = {
  id: string;
  name: string;
  date: string;
  tone?: "dark";
  render: (state: { near: boolean; active: boolean }) => ReactNode;
};

// Counted through 8 December, from v0.30.0-beta.5: non-merge commits including the tag, and net diff insertions.
const COMMITS = 458;
const LINES_ADDED = "178k";
// Read from the live site: votes are counted there, and a local build has no vote store to draw them from.
// The roadmap opens on the first cards that take votes.
const LOG_PAGES = [
  { path: "/roadmap", frame: "/roadmap#inspect", label: "Roadmap" },
  { path: "/changelog", frame: "/changelog", label: "Changelog" },
] as const;

export function Evolution({ emails, releases }: { emails: Email[]; releases: ReleaseCard[] }) {
  const track = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const wheelLock = useRef(0);
  // The stop the track is in, or travelling to. Keys and resizes read it rather
  // than the rounded scroll position, which is mid-way during a smooth scroll.
  const heading = useRef(0);
  const [index, setIndex] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [canFullscreen, setCanFullscreen] = useState(false);
  const [page, setPage] = useState<(typeof livePages)[number]["path"]>("/");
  const [email, setEmail] = useState(0);
  const [logPage, setLogPage] = useState<(typeof LOG_PAGES)[number]["path"]>("/roadmap");
  const firstDay = formatDay(0, "long");
  const lastDay = formatDay(DAYS - 1, "long");

  const stops: Stop[] = [
    {
      id: "friday-13th", name: "Friday 13th", date: START_DATE,
      render: () => (
        <div className={styles.cover}>
          <p className={styles.eyebrow}>{firstDay} → {lastDay} 2026</p>
          <h1>{DAYS - 1} days of Carbon.</h1>
          <p className={styles.lede}>
            What changed since Friday the 13th, from Spaces and Carbon Sans to Atoms and the Showcase.
          </p>
          <dl className={styles.stats}>
            <div><dt>Commits</dt><dd>{COMMITS}</dd></div>
            <div><dt>Releases</dt><dd>{releases.length}</dd></div>
            <div><dt>Films</dt><dd>{films.length}</dd></div>
            <div><dt>Lines added</dt><dd>{LINES_ADDED}</dd></div>
          </dl>
          <p className={styles.hint}>Scroll, swipe or press → to follow the line.</p>
        </div>
      ),
    },
    {
      id: "newsletter", name: "Newsletter", date: "2026-11-13",
      render: () => (
        <div className={styles.split}>
          <div className={styles.copy}>
            <p className={styles.eyebrow}>Newsletter</p>
            <h2>The newsletter goes live.</h2>
            <p className={styles.lede}>On the 13th, the homepage started taking email addresses.</p>
            <Timeline items={[
              { date: "2026-11-13", text: "The email is wireframed, then built in dark and light." },
              { date: "2026-11-13", text: "Signup opens on the homepage. Each address joins a Resend segment." },
              { date: "2026-11-13", text: "Every subscriber gets the approved welcome email, once, even if they sign up twice." },
              { date: "2026-11-13", text: "A crew member presses Subscribe for you while it sends." },
              { date: "2026-11-16", text: "The email logos follow the new brand." },
            ]} />
          </div>
          <div className={styles.signup} data-scheme="dark">
            <Newsletter />
            <p>This is the real form. Try it.</p>
          </div>
        </div>
      ),
    },
    {
      id: "emails", name: "Emails", date: "2026-11-13",
      render: ({ near }) => (
        <div className={styles.split} data-wide-media>
          <div className={styles.copy}>
            <p className={styles.eyebrow}>Newsletter · Email design</p>
            <h2>One welcome, two themes.</h2>
            <p className={styles.lede}>
              The welcome email is published and sent on signup. The newsletter template is ready in dark and
              light for the first issue.
            </p>
            <div className={styles.segmented} role="group" aria-label="Choose an email">
              {emails.map(({ label }, item) => (
                <button key={label} type="button" aria-pressed={email === item} onClick={() => setEmail(item)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className={styles.mail}>
            {near && (
              <ScaledFrame width={640} label={`${emails[email].label} email`}>
                <iframe key={email} title={`${emails[email].label} email`} srcDoc={emails[email].html} sandbox="" />
              </ScaledFrame>
            )}
          </div>
        </div>
      ),
    },
    {
      id: "homepage", name: "Homepage", date: "2026-11-14",
      render: () => (
        <div className={styles.split} data-wide-media>
          <div className={styles.copy}>
            <p className={styles.eyebrow}>Website · Homepage</p>
            <h2>A new homepage.</h2>
            <p className={styles.lede}>
              On the 13th the site said “Run every agent harness in one app.” over blue stripes. By 3 December it
              said “Your agents. One place to build.” above a preview that matches the current app.
            </p>
            <p className={styles.note}>Drag the line to compare.</p>
          </div>
          <Compare
            before={{ src: "/evolution/home-before.jpg", date: "2026-11-13", alt: "The homepage on 13 November: Run every agent harness in one app." }}
            after={{ src: "/evolution/home-after.jpg", date: "2026-12-03", alt: "The homepage on 3 December: Your agents. One place to build." }} />
        </div>
      ),
    },
    { id: "agents", name: "Agents", date: "2026-11-15", render: () => <ChapterSlide chapter={chapters.agents} /> },
    { id: "design", name: "Design", date: "2026-11-17", render: () => <ChapterSlide chapter={chapters.canvas} /> },
    { id: "spaces", name: "Spaces", date: "2026-11-20", render: () => <ChapterSlide chapter={chapters.spaces} /> },
    {
      id: "website", name: "Website", date: "2026-11-22",
      render: ({ near }) => (
        <div className={styles.split} data-wide-media>
          <div className={styles.copy}>
            <p className={styles.eyebrow}>Website</p>
            <h2>The site grew new rooms.</h2>
            <Timeline items={website} />
          </div>
          <div className={styles.browser}>
            <div className={styles.addressBar}>
              <div role="group" aria-label="Choose a page">
                {livePages.map(({ path, label }) => (
                  <button key={path} type="button" aria-pressed={page === path} onClick={() => setPage(path)}>
                    {label}
                  </button>
                ))}
              </div>
              <a href={page} target="_blank" rel="noreferrer">Open <ArrowUpRight aria-hidden="true" /></a>
            </div>
            {near && (
              <ScaledFrame width={1440} label="Live website">
                <iframe key={page} title={`Carbon website: ${page}`} src={page} />
              </ScaledFrame>
            )}
          </div>
        </div>
      ),
    },
    { id: "coding", name: "Coding", date: "2026-11-26", render: () => <ChapterSlide chapter={chapters.coding} /> },
    {
      id: "films", name: "Films", date: "2026-11-27", tone: "dark",
      render: ({ active }) => (
        <div className={styles.filmSlide}>
          <div className={styles.filmHead}>
            <p className={styles.eyebrow}>Films · 19 November – 3 December</p>
            <h2>{films.length} films.</h2>
          </div>
          <FilmGallery active={active} />
        </div>
      ),
    },
    { id: "automations", name: "Automations", date: "2026-11-30", render: () => <ChapterSlide chapter={chapters.automations} /> },
    {
      id: "identity", name: "Identity", date: "2026-12-01",
      render: () => (
        <div className={styles.identity}>
          <p className={styles.eyebrow}>Identity</p>
          <h2>Three marks in nineteen days.</h2>
          <ol>
            {marks.map(({ src, date, name }) => (
              <li key={src}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={src} alt={`${name} Carbon logo`} />
                <strong>{name}</strong>
                <time dateTime={date}>{formatDay(dayOf(date), "long")}</time>
              </li>
            ))}
          </ol>
          <p className={styles.lede}>
            The orb sits on the Dock icon, the site, the docs, the emails and the iPhone app. Since 1 December
            it is the activity mark too, its pixels moving while the agent works.
          </p>
        </div>
      ),
    },
    {
      id: "carbon-sans", name: "Carbon Sans", date: "2026-12-02",
      render: () => (
        <div className={styles.split}>
          <div className={styles.copy}>
            <p className={styles.eyebrow}>Type · Carbon Sans</p>
            <h2>A typeface of its own.</h2>
            <p className={styles.lede}>
              Carbon Sans is one variable upright sans, Thin to Black. Every word in this deck is set in it.
            </p>
            <Timeline items={carbonSans.items} />
          </div>
          <FontSpecimen stats={carbonSans.stats} />
        </div>
      ),
    },
    {
      id: "font-page", name: "Font page", date: "2026-12-02",
      render: ({ near }) => (
        <div className={styles.split} data-wide-media>
          <div className={styles.copy}>
            <p className={styles.eyebrow}>Website · Font page</p>
            <h2>A home for the font.</h2>
            <p className={styles.lede}>
              The font page shows every weight in motion, a playground to type in, a glyph inspector with
              its outlines, and how to install it.
            </p>
            <p className={styles.note}>The page is live. Scroll inside it.</p>
          </div>
          <div className={styles.browser}>
            <div className={styles.addressBar}>
              <span className={styles.address}>carbonhq.sh/font</span>
              <a href="/font" target="_blank" rel="noreferrer">Open <ArrowUpRight aria-hidden="true" /></a>
            </div>
            {near && (
              <ScaledFrame width={1440} label="Carbon Sans font page">
                <iframe title="Carbon Sans font page" src="/font" />
              </ScaledFrame>
            )}
          </div>
        </div>
      ),
    },
    {
      id: "posters", name: "Posters", date: "2026-12-03", tone: "dark",
      render: () => (
        <div className={styles.posterSlide}>
          <div className={styles.filmHead}>
            <p className={styles.eyebrow}>Posters · Carbon Sans</p>
            <h2>Ten posters for the type.</h2>
          </div>
          <PosterWall posters={sansPosters} cards={shareCards} />
        </div>
      ),
    },
    { id: "projects", name: "Projects", date: "2026-12-03", render: () => <ChapterSlide chapter={chapters.projects} /> },
    {
      id: "new-site", name: "New website", date: "2026-12-04",
      render: () => (
        <div className={styles.split} data-wide-media>
          <div className={styles.copy}>
            <p className={styles.eyebrow}>Website · Redesign</p>
            <h2>Carbon is code.</h2>
            <p className={styles.lede}>
              On 4 December the homepage was redrawn: white, one big line of type, and the orb as a molecule.
            </p>
            <Timeline items={siteDesign} />
          </div>
          <Compare
            before={{ src: "/evolution/home-after.jpg", date: "2026-12-03", alt: "The homepage on 3 December: Your agents. One place to build." }}
            after={{ src: "/evolution/home-dec5.jpg", date: "2026-12-05", alt: "The homepage on 5 December: Carbon is code." }} />
        </div>
      ),
    },
    {
      id: "agent-ready", name: "Agent-ready", date: "2026-12-04",
      render: () => (
        <div className={styles.split}>
          <div className={styles.copy}>
            <p className={styles.eyebrow}>Website · Agent-ready</p>
            <h2>A site agents can read.</h2>
            <p className={styles.lede}>
              In one afternoon carbonhq.sh learned to talk to agents: Markdown on request, an MCP server for the
              docs, WebMCP tools on the page, and discovery files where agents look for them.
            </p>
            <p className={styles.note}>Carbon’s own browser speaks WebMCP since v0.31.17.</p>
          </div>
          <dl className={styles.endpoints}>
            {agentReady.map(({ path, text }) => (
              <div key={path}>
                <dt>{path.startsWith("/") ? <a href={path} target="_blank" rel="noreferrer">{path}</a> : path}</dt>
                <dd>{text}</dd>
              </div>
            ))}
          </dl>
        </div>
      ),
    },
    {
      id: "changelog-roadmap", name: "Changelog & roadmap", date: "2026-12-04",
      render: ({ near }) => (
        <div className={styles.split} data-wide-media>
          <div className={styles.copy}>
            <p className={styles.eyebrow}>Website · Changelog and roadmap</p>
            <h2>Vote, then get credited.</h2>
            <p className={styles.lede}>
              The roadmap takes votes on what is not shipped yet, and the changelog can name who built a release
              and how many people asked for it.
            </p>
            <Timeline items={changelogRoadmap} />
          </div>
          <div className={styles.browser}>
            <div className={styles.addressBar}>
              <div role="group" aria-label="Choose a page">
                {LOG_PAGES.map(({ path, label }) => (
                  <button key={path} type="button" aria-pressed={logPage === path} onClick={() => setLogPage(path)}>
                    {label}
                  </button>
                ))}
              </div>
              <a href={SITE + logPage} target="_blank" rel="noreferrer">Open <ArrowUpRight aria-hidden="true" /></a>
            </div>
            {near && (
              <ScaledFrame width={1440} label="Live changelog and roadmap">
                <iframe key={logPage} title={`Carbon website: ${logPage}`}
                  src={SITE + LOG_PAGES.find(({ path }) => path === logPage)!.frame} />
              </ScaledFrame>
            )}
          </div>
        </div>
      ),
    },
    {
      id: "discord", name: "Discord", date: "2026-12-04", tone: "dark",
      render: () => (
        <div className={styles.cover} data-variant="discord">
          <p className={styles.eyebrow}>Community · Friday 4 December</p>
          <h1>Join the <span className={styles.brandWord}><OrbMark />crew</span> <span className={styles.brandWord}>on <DiscordLogo className={styles.discordMark} />Discord.</span></h1>
          <p className={styles.lede}>
            Ask questions, share what you build with your agents, and tell us what should come next.
          </p>
          <div className={styles.actions}>
            <a className={styles.primary} href={DISCORD} target="_blank" rel="noreferrer">
              <DiscordLogo /> Join the Discord
            </a>
          </div>
          <p className={styles.hint}>{DISCORD.replace("https://", "")}</p>
        </div>
      ),
    },
    {
      id: "showcase", name: "Showcase", date: "2026-12-05",
      render: ({ near }) => (
        <div className={styles.split} data-wide-media>
          <div className={styles.copy}>
            <p className={styles.eyebrow}>Website · Showcase</p>
            <h2>See what people build with Carbon.</h2>
            <Timeline items={showcase} />
          </div>
          <div className={styles.browser}>
            <div className={styles.addressBar}>
              <span className={styles.address}>carbonhq.sh/showcase</span>
              <a href="/showcase" target="_blank" rel="noreferrer">Open <ArrowUpRight aria-hidden="true" /></a>
            </div>
            {near && (
              <ScaledFrame width={1440} label="Carbon Showcase">
                <iframe title="Carbon Showcase" src="/showcase" />
              </ScaledFrame>
            )}
          </div>
        </div>
      ),
    },
    { id: "atoms", name: "Atoms", date: "2026-12-06", render: () => <ChapterSlide chapter={chapters.atoms} /> },
    { id: "workspace", name: "Workspace", date: "2026-12-07", render: () => <ChapterSlide chapter={chapters.workspace} /> },
    {
      id: "releases", name: "Releases", date: END_DATE,
      render: () => (
        <div className={styles.releases}>
          <div>
            <p className={styles.eyebrow}>App · Releases</p>
            <h2>{releases.length} releases.</h2>
            <p className={styles.lede}>
              From {releases[0]?.version} to {releases.at(-1)?.version}, read from the changelog.
            </p>
          </div>
          <ol>
            {releases.map(({ version, date, highlights }) => (
              <li key={version}>
                <span><strong>{version}</strong><time dateTime={date}>{formatDay(dayOf(date))}</time></span>
                <ul>{highlights.map((text) => <li key={text}>{text}</li>)}</ul>
              </li>
            ))}
          </ol>
        </div>
      ),
    },
    {
      id: "today", name: "Today", date: END_DATE,
      render: () => (
        <div className={styles.cover} data-variant="outro">
          <p className={styles.eyebrow}>{lastDay}</p>
          <h1>Friday the 13th turned out fine.</h1>
          <p className={styles.lede}>Carbon v{releases.at(-1)?.version} is out now.</p>
          <div className={styles.actions}>
            <DownloadButton className={styles.primary} />
            <button type="button" className={styles.secondary} onClick={() => go(0)}>
              <RotateCcw aria-hidden="true" /> Back to the 13th
            </button>
          </div>
        </div>
      ),
    },
  ];

  const days = stops.map((stop) => dayOf(stop.date));
  const count = stops.length;

  const go = useCallback((next: number, smooth = true) => {
    const element = track.current;
    if (!element) return;
    const target = Math.max(0, Math.min(count - 1, next));
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    heading.current = target;
    element.scrollTo({ left: target * element.clientWidth, behavior: smooth && !reduced ? "smooth" : "instant" });
  }, [count]);

  // The ruler's marker follows the scroll continuously, so it is written
  // straight to a CSS variable rather than through React state on every frame.
  useEffect(() => {
    const element = track.current!;
    let frame = 0;
    let settle = 0;
    const update = () => {
      frame = 0;
      const progress = element.scrollLeft / Math.max(1, element.clientWidth);
      const from = Math.max(0, Math.min(count - 1, Math.floor(progress)));
      const to = Math.min(count - 1, from + 1);
      const day = days[from] + (days[to] - days[from]) * (progress - from);
      ruler.current?.style.setProperty("--at", String(day / (DAYS - 1)));
      const current = Math.max(0, Math.min(count - 1, Math.round(progress)));
      setIndex(current);
      window.clearTimeout(settle);
      settle = window.setTimeout(() => {
        heading.current = current;
        history.replaceState(null, "", `#${stops[current].id}`);
      }, 150);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(update); };
    element.addEventListener("scroll", onScroll, { passive: true });
    update();
    return () => {
      element.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
      window.clearTimeout(settle);
    };
    // `days` and `stops` are rebuilt each render but never change shape.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count]);

  useEffect(() => {
    const followHash = (smooth: boolean) => {
      const target = stops.findIndex(({ id }) => `#${id}` === location.hash);
      if (target !== -1 && target !== heading.current) go(target, smooth);
    };
    const onHashChange = () => followHash(true);
    followHash(false);
    setCanFullscreen(document.fullscreenEnabled);
    const syncFullscreen = () => setFullscreen(document.fullscreenElement === shell.current);
    window.addEventListener("hashchange", onHashChange);
    document.addEventListener("fullscreenchange", syncFullscreen);
    return () => {
      window.removeEventListener("hashchange", onHashChange);
      document.removeEventListener("fullscreenchange", syncFullscreen);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A resize changes the slide width but not scrollLeft, which would then point
  // between two slides.
  useEffect(() => {
    const element = track.current!;
    let width = element.clientWidth;
    const observer = new ResizeObserver(() => {
      if (element.clientWidth === width) return;
      width = element.clientWidth;
      element.scrollTo({ left: heading.current * width, behavior: "instant" });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    function navigate(event: KeyboardEvent) {
      const target = event.target instanceof Element ? event.target : null;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey ||
        target?.closest("input, textarea, select, video, [contenteditable]")) return;
      if (event.key === " " && target?.closest("button, a")) return;
      const from = heading.current;
      const destinations: Partial<Record<string, number>> = {
        ArrowLeft: from - 1, PageUp: from - 1, ArrowRight: from + 1, PageDown: from + 1,
        " ": event.shiftKey ? from - 1 : from + 1, Home: 0, End: count - 1,
      };
      const next = destinations[event.key];
      if (typeof next !== "number") return;
      event.preventDefault();
      go(next);
    }
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [count, go]);

  // A mouse wheel only scrolls vertically, so a vertical flick steps one stop.
  // Content that scrolls on its own keeps the wheel until it reaches an end.
  useEffect(() => {
    const element = track.current!;
    function onWheel(event: WheelEvent) {
      if (Math.abs(event.deltaX) >= Math.abs(event.deltaY) || event.ctrlKey) return;
      let node = event.target instanceof Element ? event.target : null;
      while (node && node !== element) {
        const { overflowY } = getComputedStyle(node);
        const scrolls = (overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight + 1;
        if (scrolls) {
          const atEnd = event.deltaY > 0
            ? node.scrollTop + node.clientHeight >= node.scrollHeight - 1
            : node.scrollTop <= 0;
          if (!atEnd) return;
        }
        node = node.parentElement;
      }
      event.preventDefault();
      const now = performance.now();
      if (now < wheelLock.current || Math.abs(event.deltaY) < 8) return;
      wheelLock.current = now + 650;
      go(heading.current + Math.sign(event.deltaY));
    }
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [go]);

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === shell.current) await document.exitFullscreen();
      else await shell.current?.requestFullscreen();
    } catch {
      setCanFullscreen(false);
    }
  }

  function jumpToDay(day: number) {
    const target = days.findIndex((stopDay) => stopDay >= day);
    go(target === -1 ? count - 1 : target);
  }

  const stopDays = new Set(days);

  return (
    <div ref={shell} className={styles.shell} data-tone={stops[index].tone}>
      <header className={styles.header}>
        <a href="/" className={styles.brand} aria-label="Carbon website"><Wordmark /></a>
        <p className={styles.where} aria-live="polite">
          <span>{String(index + 1).padStart(2, "0")} / {String(count).padStart(2, "0")}</span>
          {stops[index].name}
        </p>
        <div className={styles.tools}>
          {canFullscreen && (
            <button type="button" className={styles.icon} onClick={toggleFullscreen}
              aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}>
              {fullscreen ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
            </button>
          )}
        </div>
      </header>

      <div ref={track} className={styles.track} aria-roledescription="carousel" aria-label="Carbon since Friday the 13th">
        {stops.map((stop, item) => (
          <article key={stop.id} id={stop.id} className={styles.slide} data-tone={stop.tone}
            aria-roledescription="slide" aria-label={`${item + 1} of ${count}: ${stop.name}`}
            inert={item !== index} aria-hidden={item !== index}>
            <div className={styles.stamp} aria-hidden>
              <span>{new Date(START + days[item] * 86_400_000).getUTCDate()}</span>
              {formatDay(days[item])}
            </div>
            <div className={styles.body}>{stop.render({ near: Math.abs(item - index) <= 1, active: item === index })}</div>
          </article>
        ))}
      </div>

      <footer className={styles.footer}>
        <button type="button" className={styles.icon} aria-label="Previous stop" aria-disabled={index === 0}
          onClick={() => go(heading.current - 1)}><ArrowLeft aria-hidden="true" /></button>
        <div ref={ruler} className={styles.ruler} role="group" aria-label={`Days from ${firstDay} to ${lastDay}`}>
          <span className={styles.rail} aria-hidden />
          <span className={styles.marker} aria-hidden />
          {Array.from({ length: DAYS }, (_, day) => {
            const date = new Date(START + day * 86_400_000);
            const stopHere = stopDays.has(day);
            return (
              <button key={day} type="button" className={styles.day} style={{ "--day": day / (DAYS - 1) } as React.CSSProperties}
                data-stop={stopHere || undefined} data-current={days[index] === day || undefined}
                data-friday13={day === 0 || undefined} disabled={!stopHere}
                aria-label={formatDay(day, "long")} onClick={() => jumpToDay(day)}>
                <span className={styles.tick} aria-hidden />
                <span className={styles.dayLabel} aria-hidden>
                  {date.toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "narrow" })}
                  <b>{date.getUTCDate()}</b>
                </span>
              </button>
            );
          })}
        </div>
        <button type="button" className={styles.icon} aria-label="Next stop" aria-disabled={index === count - 1}
          onClick={() => go(heading.current + 1)}><ArrowRight aria-hidden="true" /></button>
      </footer>
    </div>
  );
}
