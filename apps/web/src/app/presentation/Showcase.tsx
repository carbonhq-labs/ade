"use client";

import { ArrowUpRight, Copy, Globe, Gamepad2, Mail, Play } from "lucide-react";
import Image from "next/image";
import { useRef, useState } from "react";
import { INSTAGRAM, LINKEDIN, SITE, X_PROFILE } from "@/lib/links";
import { CarouselScene, Player, ReelScene, type CarouselId, type ReelId } from "./Campaign";
import { carousels, posters, ugcPosters } from "./artwork";
import { ComingScene, CommunityScene } from "./Community";
import styles from "./showcase.module.css";

const pages = {
  "website-coding": { path: "/", title: "Carbon homepage" },
  game: { path: "/game", title: "Tower Shift game" },
  roadmap: { path: "/roadmap", title: "Carbon roadmap", live: true },
  credits: { path: "/changelog", title: "Carbon changelog" },
  showcase: { path: "/showcase", title: "Carbon showcase", live: true },
} as const;

const socials = [
  { name: "X", handle: "@carbonhq_", href: X_PROFILE, file: "carbon-x.png", width: 1500, height: 500 },
  { name: "LinkedIn", handle: "Carbon", href: LINKEDIN, file: "carbon-linkedin.png", width: 4200, height: 700 },
];

type Playable = CarouselId | ReelId;

// Instagram's grid, newest first, each post opening the chapter that plays it.
const posts: { image: string; title: string; kind: "carousel" | "reel"; chapter: Playable }[] = [
  { image: "design-cover.webp", title: "Design.", kind: "carousel", chapter: "designers" },
  { image: "build-cover.webp", title: "Build.", kind: "carousel", chapter: "developers" },
  { image: "campaign/ig-atoms.webp", title: "Meet Atoms.", kind: "reel", chapter: "atoms" },
  { image: "campaign/ig-designers.webp", title: "Carbon for designers", kind: "reel", chapter: "designers" },
  { image: "campaign/ig-developers.webp", title: "Carbon for developers", kind: "reel", chapter: "developers" },
  { image: "campaign/ig-film.webp", title: "All made from Carbon", kind: "reel", chapter: "film" },
];


const emails = [
  { id: "welcome", label: "Welcome", subject: "Welcome to Carbon" },
  { id: "newsletter-dark", label: "Newsletter · Dark", subject: "Carbon 0.30 is in beta" },
  { id: "newsletter-light", label: "Newsletter · Light", subject: "Carbon 0.30 is in beta" },
] as const;

type ShowcaseId = keyof typeof pages | Playable | "newsletters" | "socials" | "posters" | "ugc" | "carousels" | "community" | "coming";
const host = new URL(SITE).host;
const asset = "/presentation/";

function BrowserScene({ page }: { page: keyof typeof pages }) {
  const { path, title } = pages[page];
  // Votes and submitted projects live in the production store, which a preview or a local
  // build has no key for: framed from here, those pages draw no upvotes and one card.
  const src = "live" in pages[page] ? new URL(path, SITE).href : path;
  const Icon = page === "game" ? Gamepad2 : Globe;

  return (
    <div className={styles.browser}>
      <div className={styles.addressBar}>
        <span><Icon aria-hidden="true" />{host}{path}</span>
        <a href={src} target="_blank" rel="noreferrer">
          Open in new tab <ArrowUpRight aria-hidden="true" />
        </a>
      </div>
      <iframe title={title} src={src} allow="fullscreen" />
    </div>
  );
}

/// The emails Resend sends, one at a time, framed like a mail client's reading pane.
function NewsletterScene() {
  const [selected, setSelected] = useState(0);
  const { id, subject } = emails[selected];
  const src = `${asset}emails/${id}`;

  return (
    <div className={styles.inbox}>
      <div className={styles.picker} role="group" aria-label="Choose an email">
        {emails.map(({ id, label }, index) => (
          <button type="button" key={id} aria-pressed={selected === index} onClick={() => setSelected(index)}>
            {label}
          </button>
        ))}
      </div>
      <div className={styles.browser}>
        <div className={styles.addressBar}>
          <span><Mail aria-hidden="true" />Carbon &lt;newsletter@carbonhq.sh&gt; · {subject}</span>
          <a href={src} target="_blank" rel="noreferrer">
            Open in new tab <ArrowUpRight aria-hidden="true" />
          </a>
        </div>
        <iframe key={id} title={subject} src={src} />
      </div>
    </div>
  );
}

function Instagram({ onOpen }: { onOpen: (chapter: Playable) => void }) {
  return (
    <section className={styles.instagram} aria-label="Instagram">
      <a className={styles.socialHeader} href={INSTAGRAM} target="_blank" rel="noreferrer">
        <strong>Instagram</strong>
        <span>@carbonhq</span>
        <ArrowUpRight aria-hidden="true" />
      </a>
      <div className={styles.profile}>
        <Image src="/icon.png" alt="" width={64} height={64} unoptimized />
        <p>
          <strong>carbonhq</strong>
          <span>The building block of design and code.</span>
          <span>Free, open-source workspace for coding agents. Mac.</span>
        </p>
      </div>
      <ul className={styles.grid}>
        {posts.map(({ image, title, kind, chapter }) => (
          <li key={image}>
            <button type="button" aria-label={`${title}, ${kind}. Play it here.`} onClick={() => onOpen(chapter)}>
              <Image src={asset + image} alt="" fill sizes="160px" unoptimized />
              {kind === "carousel" ? <Copy aria-hidden="true" /> : <Play aria-hidden="true" />}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SocialScene({ onOpen }: { onOpen: (chapter: Playable) => void }) {
  const feed = useRef<HTMLVideoElement>(null);

  return (
    <div className={styles.wall}>
      <Instagram onOpen={onOpen} />
      <figure className={styles.feed}>
        <Player video={feed} file="feed-designers" label="The Design. carousel in the Instagram feed" story loop />
        <figcaption>Design. in the feed</figcaption>
      </figure>
      <ul className={styles.socials}>
        {socials.map(({ name, handle, href, file, width, height }) => (
          <li key={name}>
            <a className={styles.social} href={href} target="_blank" rel="noreferrer">
              <span className={styles.socialHeader}>
                <strong>{name}</strong>
                <span>{handle}</span>
                <ArrowUpRight aria-hidden="true" />
              </span>
              <Image src={asset + file} alt="" width={width} height={height} unoptimized />
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function PosterGallery({ posters }: { posters: readonly { file: string; title: string; series: string }[] }) {
  const [selected, setSelected] = useState(0);
  const poster = posters[selected];

  return (
    <div className={styles.gallery}>
      <figure className={styles.poster}>
        <div className={styles.artwork}>
          <Image key={poster.file} src={asset + poster.file + ".webp"} alt={poster.title} fill unoptimized />
        </div>
        <figcaption aria-live="polite">
          <span>{poster.series}</span><strong>{poster.title}</strong>
        </figcaption>
      </figure>
      <div className={styles.filmstrip} role="group" aria-label="Choose a poster">
        {posters.map(({ file, title, series }, index) => (
          <button type="button" key={file} aria-label={`${series} — ${title}`} aria-pressed={selected === index}
            onClick={() => setSelected(index)}>
            <Image src={asset + file + "-thumb.webp"} alt="" width={64} height={80} unoptimized />
          </button>
        ))}
      </div>
    </div>
  );
}

/// The canvas carousels, one at a time: a slide large, its carousel's slides
/// in the filmstrip below, and the carousels to pick from above it.
function CarouselGallery() {
  const [selected, setSelected] = useState(0);
  const [slide, setSlide] = useState(0);
  const carousel = carousels[selected];
  const file = (item: number) => `${asset}carousels/${carousel.id}-${String(item + 1).padStart(2, "0")}`;

  return (
    <div className={styles.gallery} data-gallery="carousels">
      <figure className={styles.poster}>
        <div className={styles.artwork}>
          <Image key={file(slide)} src={file(slide) + ".webp"} alt={`${carousel.title}, slide ${slide + 1}`} fill unoptimized />
        </div>
        <figcaption aria-live="polite">
          <span>{slide + 1} / {carousel.slides}</span><strong>{carousel.title}</strong>
        </figcaption>
      </figure>
      <div className={styles.picker} role="group" aria-label="Choose a carousel">
        {carousels.map(({ id, title }, index) => (
          <button type="button" key={id} aria-pressed={selected === index}
            onClick={() => { setSelected(index); setSlide(0); }}>
            {title}
          </button>
        ))}
      </div>
      <div className={styles.filmstrip} role="group" aria-label="Choose a slide">
        {Array.from({ length: carousel.slides }, (_, item) => (
          <button type="button" key={file(item)} aria-label={`Slide ${item + 1}`} aria-pressed={slide === item}
            onClick={() => setSlide(item)}>
            <Image src={file(item) + "-thumb.webp"} alt="" width={64} height={80} unoptimized />
          </button>
        ))}
      </div>
    </div>
  );
}

export function Showcase({ chapter, onOpen }: { chapter: ShowcaseId; onOpen: (chapter: ShowcaseId) => void }) {
  return (
    <div className={styles.scene} data-scene={chapter}>
      {chapter === "socials" ? <SocialScene onOpen={onOpen} />
        : chapter === "newsletters" ? <NewsletterScene />
        : chapter === "posters" ? <PosterGallery posters={posters} />
        : chapter === "ugc" ? <PosterGallery posters={ugcPosters} />
        : chapter === "carousels" ? <CarouselGallery />
        : chapter === "community" ? <CommunityScene onOpen={onOpen} />
        : chapter === "coming" ? <ComingScene />
        : chapter === "designers" || chapter === "developers" ? <CarouselScene id={chapter} />
        : chapter === "atoms" || chapter === "film" || chapter === "product" || chapter === "atoms-launch" || chapter === "lucas" ? <ReelScene id={chapter} />
        : <BrowserScene page={chapter} />}
    </div>
  );
}
