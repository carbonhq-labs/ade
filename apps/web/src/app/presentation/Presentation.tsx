"use client";

import { ArrowLeft, ArrowRight, Maximize, Minimize, RotateCcw, Scan, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DownloadButton } from "@/components/DownloadButton";
import { Hero } from "@/components/illustrations/Hero";
import { desktopHeroWindow } from "@/components/illustrations/heroWindowSize";
import type { RailPlace } from "@/components/app/Window";
import { Wordmark } from "@/components/Wordmark";
import { AtomsFeature } from "./features/Atoms";
import { AutomationsFeature } from "./features/Automations";
import { BoardFeature } from "./features/Board";
import { CrewFeature } from "./features/Crew";
import { IssuesFeature } from "./features/Issues";
import { SpacesFeature } from "./features/Spaces";
import { DesignFeature } from "./features/Design";
import { AgentPicker } from "./Scenes";
import { Showcase } from "./Showcase";
import styles from "./presentation.module.css";

const chapters = [
  { id: "opening", name: "Intro", title: "Meet Carbon.",
    description: "The building block of design and code. A free, open-source workspace for coding agents.", focus: "window" },
  { id: "lucas", name: "Presentation", title: "Lucas presents Carbon.",
    description: "Lucas walks carbonhq.sh top to bottom, from Carbon is code to Build what’s next. Turn the sound on.", focus: "window", showcase: true },
  { id: "agents", name: "Agents", title: "Bring your own agent.",
    description: "Your agents, your subscriptions. Pick a harness and model in the composer, then try Codex or pi.", focus: "agents" },
  { id: "crew", name: "Crew", title: "Fan the work out.", surface: "crew",
    description: "Subagents report back in one card, and sessions a chat starts join its crew, each in its own worktree. Open a crew member.", focus: "window" },
  { id: "spaces", name: "Spaces", title: "Keep the docs beside the work.", surface: "spaces",
    description: "Pages, slides, images and videos, linked to your projects. Agents read and edit them too. Open a page, or star one.", focus: "window" },
  { id: "automations", name: "Automations", title: "Put a prompt on a schedule.", surface: "automations",
    description: "Each run starts a fresh session, on a schedule or on a Board message. Open one and press Run now.", focus: "window" },
  { id: "design", name: "Design", title: "Point and ask.", surface: "design",
    description: "Pick Ask in the canvas toolbar and drag over the orange card. The crop goes to the canvas chat; send it and watch the agent edit the layer.", focus: "window" },
  { id: "issues", name: "Issues", title: "Your issues, beside the code.", surface: "issues",
    description: "Linear and GitHub issues in one list, grouped by status. Open one to see what blocks it, then work on it.", focus: "window" },
  { id: "atoms", name: "Atoms", title: "Agents that stay on.", surface: "atoms",
    description: "Atoms keep a role, a memory and routines. They work through tasks and wait for you when they need to. Send one a message.", focus: "window" },
  { id: "board", name: "Board", title: "One board for people and agents.", surface: "board",
    description: "Atoms post updates, hand off work and claim tasks in channels. Open a thread and reply.", focus: "window" },
  { id: "remote", name: "Run Carbon", title: "Run Carbon on all your machines.",
    description: "Sessions run on this Mac or on a Linux server over SSH. Quit the app and they keep running.", focus: "local" },
  { id: "website-coding", name: "Website", title: "carbonhq.sh",
    description: "The new homepage, from Carbon is code to Meet Atoms. Scroll it here or open it in a tab.", focus: "window", showcase: true },
  { id: "newsletters", name: "Newsletters", title: "Straight to the inbox.",
    description: "The welcome email every subscriber gets, and the newsletter in dark and light. Pick one to read it here.", focus: "window", showcase: true },
  { id: "film", name: "Film", title: "All made from Carbon.",
    description: "35,000 years of drawing, from charcoal to graphite. Turn the sound on.", focus: "window", showcase: true },
  { id: "product", name: "Product film", title: "Build what’s next.",
    description: "Every part of Carbon in one minute, made from the real app. Turn the sound on.", focus: "window", showcase: true },
  { id: "atoms-launch", name: "Atoms film", title: "Carbon Atoms.",
    description: "Atoms from first sketch to a full roster: a shape, a job, routines and handoffs. Turn the sound on.", focus: "window", showcase: true },
  { id: "game", name: "Arcade", title: "Tower Shift.",
    description: "Carbon’s arcade game, on the site. Climb the server tower, rescue your crew and bring the signal back.", focus: "window", showcase: true },
  { id: "socials", name: "Socials", title: "Follow Carbon.",
    description: "Instagram, X and LinkedIn. Pick an Instagram post to play it here.", focus: "window", showcase: true },
  { id: "designers", name: "Designers", title: "Carbon is design.",
    description: "The Design. carousel from Instagram. Pick a slide, or let it play through.", focus: "window", showcase: true },
  { id: "developers", name: "Developers", title: "Carbon is code.",
    description: "The Build. carousel from Instagram. Pick a slide, or let it play through.", focus: "window", showcase: true },
  { id: "meet-atoms", name: "Meet Atoms", title: "Meet Atoms.",
    description: "Give them a shape and a job. They remember, and pass the work along.", focus: "window", showcase: "atoms" },
  { id: "posters", name: "Posters", title: "Carbon posters.",
    description: "From the Design. and Build. covers to the poster library.", focus: "window", showcase: true },
  { id: "carousels", name: "Carousels", title: "Carbon carousels.",
    description: "Ten carousels, from The Designer Saga to Everywhere. Pick one and step through its slides.", focus: "window", showcase: true },
  { id: "community", name: "Community", title: "Join the community.",
    description: "Carbon is built in the open. Talk to the team, vote, contribute and show your work.", focus: "window", showcase: true },
  { id: "roadmap", name: "Roadmap", title: "Vote on what’s next.",
    description: "Every card not shipped yet takes an upvote, one per visitor.", focus: "window", showcase: true },
  { id: "credits", name: "Credits", title: "Credit where it’s due.",
    description: "Releases name their contributors, and a shipped feature says how many voted for it.", focus: "window", showcase: true },
  { id: "showcase", name: "Showcase", title: "Built with Carbon.",
    description: "A wall of projects people made with Carbon. Add yours from the page.", focus: "window", showcase: true },
  { id: "ugc", name: "UGC", title: "Made with Carbon.",
    description: "The #MadeWithCarbon call: show us what you built, your Atom and your setup. The three most viral posts win merch, and the first $100 too.", focus: "window", showcase: true },
  { id: "coming", name: "Coming", title: "Coming next.",
    description: "Share your Atoms, and bring new features to your Carbon.", focus: "window", showcase: true },
  { id: "outro", name: "Outro", title: "Build what’s next.",
    description: "Free and open source. Bring your agents, open a project, start building.", focus: "window" },
] as const;

type Chapter = (typeof chapters)[number];
type CodingFocus = Chapter["focus"];
type Workspace = Extract<Chapter, { surface: string }>["surface"] | "coding";
type ShowcaseKey = Parameters<typeof Showcase>[0]["chapter"];

const workspaces: Workspace[] = ["coding", "crew", "spaces", "automations", "design", "issues", "atoms", "board"];

function workspaceOf(chapter: Chapter): Workspace {
  return "surface" in chapter ? chapter.surface : "coding";
}

// The Meet Atoms film plays under the key "atoms", which the Atoms feature chapter owns as an id.
function showcaseOf(chapter: Chapter): ShowcaseKey | undefined {
  if (!("showcase" in chapter)) return;
  return chapter.showcase === true ? chapter.id as ShowcaseKey : chapter.showcase;
}
type Size = { width: number; height: number };
type Bounds = Size & { x: number; y: number };
type Camera = { x: number; y: number; scale: number };

const wholeWindow: Bounds = { x: 0, y: 0, width: desktopHeroWindow.width, height: desktopHeroWindow.height };

function frameCamera(viewport: Size, frame: Bounds, margin: number, align = 0.5): Camera {
  const scale = Math.min((viewport.width - margin * 2) / frame.width, (viewport.height - margin * 2) / frame.height);
  return {
    x: viewport.width * align - (frame.x + frame.width / 2) * scale,
    y: viewport.height / 2 - (frame.y + frame.height / 2) * scale,
    scale,
  };
}

function transform({ x, y, scale }: Camera) {
  return `translate3d(${x}px, ${y}px, 0) scale(${scale})`;
}

function locate(surface: HTMLElement, selector: string): Bounds | undefined {
  const target = surface.querySelector(selector)?.getBoundingClientRect();
  if (!target?.width) return;
  const frame = surface.getBoundingClientRect();
  const scale = frame.width / wholeWindow.width;
  return {
    x: (target.left - frame.left) / scale,
    y: (target.top - frame.top) / scale,
    width: target.width / scale,
    height: target.height / scale,
  };
}

function frameFor(surface: HTMLElement, focus: Chapter["focus"], narrow: boolean): Bounds | undefined {
  if (focus === "window") return wholeWindow;
  if (focus === "agents") {
    const trigger = locate(surface, '[data-tour-target="agents"]');
    if (trigger) return { x: trigger.x - (narrow ? 190 : 265), y: trigger.y - 160, width: narrow ? 355 : 550, height: 295 };
  }
  if (focus === "local") {
    const summary = locate(surface, '[aria-label="Pinned summary"]');
    if (summary) return { ...summary, x: summary.x - 16, y: summary.y - 16, width: summary.width + 32, height: 355 };
  }
}

export function Presentation() {
  const [index, setIndex] = useState(0);
  const [overview, setOverview] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [canFullscreen, setCanFullscreen] = useState(false);
  const [traveling, setTraveling] = useState(false);
  const [ready, setReady] = useState(false);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  const [workspace, setWorkspace] = useState<Workspace>("coding");
  const [codingFocus, setCodingFocus] = useState<CodingFocus>("window");
  const activeWorkspace = useRef<Workspace>("coding");
  const preparedCodingFocus = useRef<CodingFocus>("window");
  const viewport = useRef<HTMLElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const surfaces = useRef<Partial<Record<Workspace, HTMLDivElement | null>>>({});
  const shell = useRef<HTMLDivElement>(null);
  const route = useRef<HTMLElement>(null);
  const animation = useRef<Animation | null>(null);
  const viewedSize = useRef<Size | null>(null);
  const chapter = chapters[index];
  const focus = chapter.focus;
  const bookend = chapter.id === "opening" || chapter.id === "outro" ? chapter.id : undefined;
  const showcase = showcaseOf(chapter);
  const nextWorkspace = workspaceOf(chapter);

  const go = useCallback((next: number) => {
    if (!chapters[next]) return;
    setOverview(false);
    if (next !== index) {
      setTraveling(true);
      window.history.pushState(null, "", `#${chapters[next].id}`);
      setIndex(next);
    }
  }, [index]);

  function goToChapter(id: Chapter["id"]) {
    go(chapters.findIndex((item) => item.id === id));
  }

  function openShowcase(key: ShowcaseKey) {
    go(chapters.findIndex((item) => showcaseOf(item) === key));
  }

  // The rail's doors lead to the chapter that shows each place.
  function navigate(place: RailPlace | "board") {
    goToChapter(place === "home" ? "agents" : place);
  }

  useEffect(() => {
    const navigation = route.current;
    const active = navigation?.querySelector('[aria-current="step"]');
    if (!navigation || !active) return;
    const keepInView = () => {
      if (navigation.scrollWidth <= navigation.clientWidth) return;
      const strip = navigation.getBoundingClientRect();
      const item = active.getBoundingClientRect();
      navigation.scrollLeft += Math.min(0, item.left - strip.left - 4) + Math.max(0, item.right - strip.right + 4);
    };
    keepInView();
    const observer = new ResizeObserver(keepInView);
    observer.observe(navigation);
    return () => observer.disconnect();
  }, [index]);

  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = element;
      setSize((last) => width === last.width && height === last.height ? last : { width, height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (showcase) {
      animation.current?.cancel();
      setTraveling(false);
      return;
    }
    const element = world.current;
    if (!element || !size.width || !size.height) return;
    const cameraWorld = element;
    const source = surfaces.current[nextWorkspace];
    if (!source) return;
    const coding = nextWorkspace === "coding";
    const surface = source;
    const resize = viewedSize.current !== size;
    viewedSize.current = size;
    const animate = !resize && !matchMedia("(prefers-reduced-motion: reduce)").matches;
    const narrow = size.width < 700;
    const full = frameCamera(size, wholeWindow, narrow ? 13 : 38);
    let canceled = false;
    let frameId = 0;

    async function move(camera: Camera, duration: number) {
      const from = getComputedStyle(cameraWorld).transform;
      animation.current?.cancel();
      const to = transform(camera);
      cameraWorld.style.transform = to;
      if (!animate || from === "none") return;
      animation.current = cameraWorld.animate([{ transform: from }, { transform: to }],
        { duration, easing: "cubic-bezier(.24,.65,.2,1)" });
      await animation.current.finished.catch(() => {});
    }

    async function travel() {
      setTraveling(animate);
      const changingWorkspace = activeWorkspace.current !== nextWorkspace;
      const changingTask = coding && preparedCodingFocus.current !== focus &&
        (focus === "agents" || preparedCodingFocus.current === "agents");
      if (changingWorkspace || changingTask) {
        // Pull back before the app opens a new task or switches workspaces.
        await move(full, 390);
        if (canceled) return;
      }
      if (changingWorkspace) {
        activeWorkspace.current = nextWorkspace;
        setWorkspace(nextWorkspace);
      }
      if (coding && preparedCodingFocus.current !== focus) {
        preparedCodingFocus.current = focus;
        setCodingFocus(focus);
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        if (canceled) return;
      }
      const frame = frameFor(surface, focus, narrow);
      const align = narrow ? 0.5 : focus === "local" ? 0.67 : 0.5;
      let destination = overview || !frame || focus === "window" ? full : frameCamera(size, frame, narrow ? 14 : 30, align);
      if (bookend) {
        destination = frameCamera(size, wholeWindow, narrow ? 10 : 8, bookend === "opening" && !narrow ? 0.74 : 0.5);
        destination.y += narrow ? size.height * 0.17 : 12;
      }
      await move(destination, 780);
      if (canceled) return;
      setReady(true);
      setTraveling(false);
    }

    // The chapter also changes which session and composer the app preview renders.
    frameId = requestAnimationFrame(() => { frameId = requestAnimationFrame(() => { void travel(); }); });
    return () => {
      canceled = true;
      cancelAnimationFrame(frameId);
    };
  }, [bookend, focus, nextWorkspace, overview, showcase, size]);

  useEffect(() => {
    const syncChapter = () => {
      setIndex(Math.max(0, chapters.findIndex(({ id }) => `#${id}` === window.location.hash)));
      setOverview(false);
    };
    const syncFullscreen = () => setFullscreen(document.fullscreenElement === shell.current);
    syncChapter();
    setCanFullscreen(document.fullscreenEnabled);
    window.addEventListener("hashchange", syncChapter);
    document.addEventListener("fullscreenchange", syncFullscreen);
    return () => {
      window.removeEventListener("hashchange", syncChapter);
      document.removeEventListener("fullscreenchange", syncFullscreen);
      animation.current?.cancel();
    };
  }, []);

  useEffect(() => {
    function navigate(event: KeyboardEvent) {
      const target = event.target instanceof Element ? event.target : null;
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
        target?.closest("[data-surface], input, textarea, select, [contenteditable]")) return;
      if (event.key === "Escape" && overview) { setOverview(false); return; }
      if (event.key === " " && target?.closest("button, a")) return;
      const destinations: Partial<Record<string, number>> = {
        ArrowLeft: index - 1, PageUp: index - 1, ArrowRight: index + 1, PageDown: index + 1,
        " ": index + 1, Home: 0, End: chapters.length - 1,
      };
      const next = destinations[event.key];
      if (typeof next !== "number") return;
      event.preventDefault();
      go(next);
    }
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [go, index, overview]);

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === shell.current) await document.exitFullscreen();
      else await shell.current?.requestFullscreen();
    } catch {
      setCanFullscreen(false);
    }
  }

  return (
    <div ref={shell} className={styles.shell} data-scheme="dark" data-bookend={bookend}>
      <header className={styles.header}>
        <a href="/" className={styles.brand} aria-label="Carbon website"><Wordmark /></a>
        <div className={styles.toolbar}>
          <button type="button" className={styles.control} aria-pressed={overview} disabled={focus === "window"}
            onClick={() => setOverview(!overview)}>
            {overview ? <Scan aria-hidden="true" /> : <ZoomOut aria-hidden="true" />}
            <span>{overview ? "Refocus" : "Full window"}</span>
          </button>
          {canFullscreen && <button type="button" className={styles.control} onClick={toggleFullscreen}
            aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"}>
            {fullscreen ? <Minimize aria-hidden="true" /> : <Maximize aria-hidden="true" />}
          </button>}
        </div>
      </header>

      <section className={styles.caption} aria-live="polite" aria-hidden={!!bookend}>
        <div><h1>{chapter.title}</h1>{chapter.description && <p>{chapter.description}</p>}</div>
        {focus === "local" && <DownloadButton className={styles.download} />}
      </section>

      <main ref={viewport} className={styles.viewport} data-showcase={showcase}
        aria-label={showcase ? chapter.name : "Carbon workspace preview"} aria-busy={traveling} aria-hidden={!!bookend}>
        <div ref={world} className={styles.world} data-ready={ready} inert={!!showcase} aria-hidden={!!showcase}
          style={{ width: wholeWindow.width, height: wholeWindow.height }}>
          {workspaces.map((id) => (
            <div key={id} ref={(node) => { surfaces.current[id] = node; }} data-surface={id} className={styles.surface}
              data-active={workspace === id} inert={!!bookend || traveling || workspace !== id}
              aria-hidden={traveling || workspace !== id}>
              {id === "coding" ? (
                <Hero onWorkspaceChange={(next) => { if (next === "Design") goToChapter("design"); }} onNavigate={navigate}
                  presentation={{ focus: codingFocus, modelPicker: <AgentPicker key={codingFocus} initiallyOpen={codingFocus === "agents"} /> }} />
              ) : id === "design" ? <DesignFeature onNavigate={navigate} />
                : id === "crew" ? <CrewFeature onNavigate={navigate} active={workspace === "crew" && !bookend} />
                : id === "spaces" ? <SpacesFeature onNavigate={navigate} />
                : id === "automations" ? <AutomationsFeature onNavigate={navigate} />
                : id === "issues" ? <IssuesFeature onNavigate={navigate} />
                : id === "atoms" ? <AtomsFeature onNavigate={navigate} />
                : <BoardFeature onNavigate={navigate} />}
            </div>
          ))}
        </div>
        {showcase && <Showcase key={showcase} chapter={showcase} onOpen={openShowcase} />}
      </main>

      {bookend && (
        <section key={bookend} data-variant={bookend} className={styles.cover} aria-labelledby="presentation-cover-title">
          <div className={styles.coverContent}>
            <h1 id="presentation-cover-title">{chapter.title}</h1>
            <p>{chapter.description}</p>
            <div className={styles.coverActions}>
              {bookend === "opening" ? (
                <button type="button" className={styles.download} onClick={() => goToChapter("agents")}>
                  Start presentation <ArrowRight aria-hidden="true" />
                </button>
              ) : (
                <>
                  <DownloadButton className={styles.download} />
                  <button type="button" className={styles.replay} onClick={() => goToChapter("opening")}>
                    <RotateCcw aria-hidden="true" /> Replay
                  </button>
                </>
              )}
            </div>
          </div>
        </section>
      )}

      <footer className={styles.footer}>
        <nav ref={route} className={styles.route} aria-label="Presentation chapters">
          {chapters.map(({ id, name }, item) => (
            <button type="button" key={id} aria-current={index === item ? "step" : undefined}
              onClick={() => go(item)}><span aria-hidden />{name}</button>
          ))}
        </nav>
        <div className={styles.direction}>
          <button type="button" className={styles.control} aria-label="Previous chapter" aria-disabled={index === 0}
            onClick={() => go(index - 1)}><ArrowLeft aria-hidden="true" /></button>
          <button type="button" className={styles.control} aria-label="Next chapter" aria-disabled={index === chapters.length - 1}
            onClick={() => go(index + 1)}><ArrowRight aria-hidden="true" /></button>
        </div>
      </footer>
    </div>
  );
}
