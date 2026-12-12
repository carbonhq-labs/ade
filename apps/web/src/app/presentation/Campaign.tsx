"use client";

import { Pause, Play, Volume2, VolumeX } from "lucide-react";
import Image from "next/image";
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import styles from "./campaign.module.css";

const media = "/presentation/campaign/";

const carousels = {
  designers: {
    label: "Carbon for designers",
    slides: [
      { title: "Design.", line: "Carbon for designers." },
      { title: "Point and say", line: "Pin a comment where you want a change." },
      { title: "Start from your DESIGN.md", line: "Your project’s colours and type, on the canvas from the start." },
      { title: "Every size, one board", line: "Watch to poster, each frame at its real size." },
      { title: "Design to code in one click", line: "The canvas sits in your project, beside the code." },
      { title: "Carbon is design.", line: "Free and open source." },
    ],
  },
  developers: {
    label: "Carbon for developers",
    slides: [
      { title: "Build.", line: "Carbon for developers." },
      { title: "Side by side", line: "Claude Code, Codex, Grok Build, pi and fx, each in its own chat." },
      { title: "A worktree each", line: "Every session gets its own Git worktree." },
      { title: "Review in place", line: "Files, diffs, pull requests and issues, next to the chat." },
      { title: "See it running", line: "Browser previews without leaving the app." },
      { title: "Carbon is code.", line: "Free and open source." },
    ],
  },
} as const;

// Beat times are read off the rendered films, so seeking lands on the line it names.
const reels = {
  atoms: {
    file: "meet-atoms",
    label: "Meet Atoms reel",
    sound: false,
    beats: [
      { at: 0, title: "Meet Atoms." },
      { at: 2.6, title: "Give them a shape" },
      { at: 4.8, title: "and tell them what you need." },
      { at: 7.6, title: "They remember" },
      { at: 9.8, title: "and keep working," },
      { at: 12.6, title: "passing the work along" },
      { at: 15, title: "until you’re happy with the solution." },
      { at: 17, title: "Carbon, make anything." },
    ],
  },
  film: {
    file: "satellite",
    label: "All made from Carbon, a film",
    sound: true,
    beats: [
      { at: 0, title: "A multitude of lines", detail: "Design is lines coming together to make an image." },
      { at: 9, title: "35,000 years ago", detail: "Chauvet Cave. Drawn with charcoal, made from carbon." },
      { at: 22, title: "3,500 years ago", detail: "Deir el-Medina. Ink made of soot, also carbon." },
      { at: 33, title: "1509", detail: "Rome. Raphael’s School of Athens, planned in charcoal." },
      { at: 46, title: "1540", detail: "Seathwaite. Graphite, pure carbon solid enough to hold." },
      { at: 56, title: "Charcoal. Ink. Graphite.", detail: "All made from Carbon." },
    ],
  },
  lucas: {
    file: "lucas-presentation",
    label: "Lucas presents carbonhq.sh",
    sound: true,
    wide: true,
    beats: [],
  },
  product: {
    file: "product-film",
    label: "Carbon product film",
    sound: true,
    wide: true,
    beats: [
      { at: 0, title: "Board", detail: "Where your team asks." },
      { at: 9.5, title: "Atoms", detail: "Teammates that never log off." },
      { at: 15.5, title: "Issues", detail: "Linear and GitHub, built in." },
      { at: 21.5, title: "Design", detail: "Draw it beside your agents." },
      { at: 27.5, title: "Agents", detail: "Claude Code, Codex and more." },
      { at: 33, title: "Sessions", detail: "Every run in its own worktree." },
      { at: 39, title: "Spaces", detail: "Plans that stay with the work." },
      { at: 44.5, title: "Automations", detail: "Work that runs on schedule." },
      { at: 55.5, title: "Build what’s next" },
    ],
  },
  "atoms-launch": {
    file: "atoms-launch",
    label: "Carbon Atoms launch film",
    sound: true,
    wide: true,
    beats: [
      { at: 0, title: "Shape and colour", detail: "Spheres around a core, in any colour." },
      { at: 8, title: "Atoms", detail: "Always on, inside Carbon." },
      { at: 11, title: "Tell it one job", detail: "One prompt makes a new Atom." },
      { at: 13, title: "It learns its role", detail: "Written down in its AGENTS.md." },
      { at: 15, title: "Routines", detail: "A check every 30 minutes, waking only on change." },
      { at: 18, title: "Starts sessions", detail: "One worktree each." },
      { at: 21, title: "Hands work on", detail: "Triage passes it to Briefing." },
      { at: 24, title: "Asks when it needs you", detail: "An approval, right in the chat." },
      { at: 26, title: "The roster", detail: "Six Atoms, always on." },
      { at: 29, title: "Carbon Atoms" },
    ],
  },
} as const;

export type CarouselId = keyof typeof carousels;
export type ReelId = keyof typeof reels;

type PlayerProps = {
  video: RefObject<HTMLVideoElement | null>;
  file: string;
  label: string;
  story?: boolean;
  wide?: boolean;
  sound?: boolean;
  loop?: boolean;
  onEnded?: () => void;
  onTime?: (time: number, duration: number) => void;
};

/// A campaign video with play and sound controls. It starts on its own unless
/// the reader asked for reduced motion, and always muted, since browsers refuse
/// to autoplay sound.
export function Player({ video, file, label, story, wide, sound, loop, onEnded, onTime }: PlayerProps) {
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);

  useEffect(() => {
    const element = video.current;
    setPlaying(false);
    if (!element || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    void element.play().catch(() => {});
  }, [file, video]);

  function toggle() {
    const element = video.current;
    if (!element) return;
    if (element.paused) void element.play().catch(() => {});
    else element.pause();
  }

  return (
    <div className={styles.player} data-shape={wide ? "wide" : story ? "story" : "portrait"} data-playing={playing}>
      <video key={file} ref={video} poster={`${media}${file}.webp`} aria-label={label}
        muted={muted} loop={loop} playsInline preload="auto" onClick={toggle}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={onEnded}
        onTimeUpdate={(event) => onTime?.(event.currentTarget.currentTime, event.currentTarget.duration)}>
        {/* WebM first: Chromium builds without H.264, Carbon's own browser among them, can't play the MP4. */}
        <source src={`${media}${file}.webm`} type="video/webm" />
        <source src={`${media}${file}.mp4`} type="video/mp4" />
      </video>
      <div className={styles.controls}>
        <button type="button" aria-label={playing ? "Pause" : "Play"} onClick={toggle}>
          {playing ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
        </button>
        {sound && (
          <button type="button" aria-label="Sound" aria-pressed={!muted} onClick={() => {
            if (video.current) video.current.muted = !muted;
            setMuted(!muted);
          }}>
            {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
          </button>
        )}
      </div>
    </div>
  );
}

/// One Instagram carousel: each slide is its own clip, and the next one plays
/// when a slide ends, the way the post reads in the feed.
export function CarouselScene({ id }: { id: CarouselId }) {
  const { label, slides } = carousels[id];
  const [slide, setSlide] = useState(0);
  const [progress, setProgress] = useState(0);
  const video = useRef<HTMLVideoElement>(null);

  function show(next: number) {
    setProgress(0);
    if (next !== slide) { setSlide(next); return; }
    const element = video.current;
    if (!element) return;
    element.currentTime = 0;
    void element.play().catch(() => {});
  }

  return (
    <div className={styles.stage}>
      <Player video={video} file={`${id}-0${slide + 1}`} label={`${label}, slide ${slide + 1} of ${slides.length}: ${slides[slide].title}`}
        onEnded={() => show((slide + 1) % slides.length)} onTime={(time, duration) => setProgress(duration ? time / duration : 0)} />
      <ol className={styles.track} aria-label={`${label} slides`}>
        {slides.map(({ title, line }, item) => (
          <li key={title}>
            <button type="button" aria-current={item === slide ? "step" : undefined} onClick={() => show(item)}
              style={item === slide ? { "--progress": progress } as CSSProperties : undefined}>
              <Image src={`${media}${id}-0${item + 1}-thumb.webp`} alt="" width={144} height={180} unoptimized />
              <span className={styles.text}>
                <small>{String(item + 1).padStart(2, "0")}</small>
                <strong>{title}</strong>
                <span>{line}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

/// A reel with its script beside it. Each line seeks to where it is said, and
/// the line on screen stays lit. A reel with no script plays alone.
export function ReelScene({ id }: { id: ReelId }) {
  const reel = reels[id];
  const { file, label, sound, beats } = reel;
  const wide = "wide" in reel && reel.wide;
  const [time, setTime] = useState(0);
  const video = useRef<HTMLVideoElement>(null);
  const current = beats.reduce((last, beat, item) => beat.at <= time ? item : last, 0);

  function seek(at: number) {
    const element = video.current;
    if (!element) return;
    element.currentTime = at;
    setTime(at);
    void element.play().catch(() => {});
  }

  return (
    <div className={styles.stage} data-reel={id} data-shape={wide ? "wide" : undefined} data-solo={beats.length ? undefined : true}>
      <Player video={video} file={file} label={label} story={!wide} wide={wide} sound={sound} loop onTime={(at) => setTime(at)} />
      {beats.length > 0 && <ol className={styles.script} aria-label={`${label} script`}>
        {beats.map((beat, item) => (
          <li key={beat.at}>
            <button type="button" aria-current={item === current ? "step" : undefined} onClick={() => seek(beat.at)}>
              <small>{formatTime(beat.at)}</small>
              <strong>{beat.title}</strong>
              {"detail" in beat && <span>{beat.detail}</span>}
            </button>
          </li>
        ))}
      </ol>}
    </div>
  );
}

function formatTime(seconds: number) {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}
