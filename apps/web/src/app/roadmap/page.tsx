import type { Metadata } from "next";

import { MarketingFooter } from "@/components/home/MarketingFooter";
import { Title } from "@/components/home/Section";
import { MarketingNav } from "@/components/home/MarketingNav";
import { REPO } from "@/lib/links";
import r from "./art.module.css";
import { Art } from "./art";
import { THEMES, VOTABLE, type Item, type Status } from "./items";
import { Vote } from "./Vote";

const title = "Roadmap - Carbon";
const description = "What Carbon has shipped, what is on the beta channel, and what comes next.";

export const metadata: Metadata = {
  title,
  description,
  openGraph: {
    title,
    description,
    url: "/roadmap",
    siteName: "Carbon",
    type: "website",
    images: [{
      url: "/roadmap/opengraph-image.png",
      width: 1200,
      height: 630,
      type: "image/png",
      alt: "Carbon Roadmap. What’s shipped, what’s in beta, and what comes next. A halftone globe surrounded by smaller spheres.",
    }],
  },
  twitter: { card: "summary_large_image", title, description },
};

const LABEL = "text-[12px] leading-4 tracking-[-0.01em]";

/// Squares, like the changelog's. Yellow and red stay out: in the app they
/// mean "wants you" and "failed".
const STATUS: Record<Status, { label: string; mark: string }> = {
  shipped: { label: "Shipped", mark: "bg-[#3DD68C] light:bg-[#0B8A5A]" },
  early: { label: "Early access", mark: "bg-[#C98BFF] light:bg-[#8526D1]" },
  progress: {
    label: "In progress",
    mark: "bg-[linear-gradient(90deg,#fff_50%,transparent_50%)] ring-1 ring-inset ring-white light:bg-[linear-gradient(90deg,#0A0A0A_50%,transparent_50%)] light:ring-[#0A0A0A]",
  },
  planned: { label: "Planned", mark: "ring-1 ring-inset ring-[#7C7C7C] light:ring-[#8A8A8A]" },
};

const CHIP = `${LABEL} inline-flex h-6 items-center gap-2 rounded-[6px] border border-white/15 px-2 light:border-black/10`;

function Card({ item }: { item: Item }) {
  const status = STATUS[item.status];
  return (
    <li
      id={item.art}
      className={`flex min-w-0 scroll-mt-24 flex-col overflow-hidden rounded-xl border border-white/15 bg-[#0e0e0f] light:border-black/10 light:bg-white ${item.wide ? "sm:col-span-2" : ""}`}
    >
      <div className={r.stage}>
        {VOTABLE.has(item.status) && <Vote id={item.art} title={item.title} />}
        <div className="relative z-10 flex flex-wrap gap-1.5 px-4 pt-3.5">
          <span className={`${CHIP} text-white light:text-[#0A0A0A]`}>
            <span aria-hidden className={`size-2 ${status.mark}`} />
            {status.label}
          </span>
          {item.docs && (
            <a
              href={`/docs${item.docs}`}
              aria-label={`${item.title} docs`}
              className={`${CHIP} text-[#A1A1A1] transition-colors hover:border-white/30 hover:text-white light:text-[#5C5C5C] light:hover:border-black/25 light:hover:text-[#0A0A0A]`}
            >
              Docs
            </a>
          )}
        </div>
        {/* Clipped, since `Fit` draws at full size until it has measured. */}
        <div className="relative flex h-[164px] min-w-0 items-center overflow-hidden px-2">
          <Art id={item.art} wide={item.wide} />
        </div>
      </div>
      <div className="space-y-1 px-5 pt-4 pb-5 text-[15px] leading-6 tracking-[-0.01em]">
        <h3 className="font-medium text-white light:text-[#0A0A0A]">{item.title}</h3>
        <p className="text-pretty text-[#A1A1A1] light:text-[#5C5C5C]">{item.body}</p>
      </div>
    </li>
  );
}

export default function Roadmap() {
  return (
    <div
      data-home
      className="min-h-screen overflow-x-clip bg-black font-sans text-white antialiased light:bg-white light:text-[#0A0A0A]"
    >
      <MarketingNav currentPage="roadmap" />
      <main className="px-5 pb-[120px] sm:px-8">
        <div className="mx-auto w-full max-w-[960px]">
          <div data-page-part="intro" className="lg:ml-[102px] lg:max-w-[756px]">
            <h1 className="pt-16 font-sans text-[28px] leading-[32px] font-normal tracking-[-0.03em] text-balance sm:pt-[101px] sm:text-[36px] sm:leading-[40px]">
              Roadmap
            </h1>
            <p className="mt-4 text-[16px] leading-6 tracking-[-0.01em] text-[#7C7C7C] light:text-[#8A8A8A]">
              What we&apos;ve shipped, what&apos;s on the beta channel, and what comes next.
            </p>
            <ul className="mt-8 flex flex-wrap gap-x-5 gap-y-2" aria-label="Statuses">
              {Object.values(STATUS).map((s) => (
                <li key={s.label} className={`${LABEL} flex items-center gap-2 text-[#A1A1A1] light:text-[#5C5C5C]`}>
                  <span aria-hidden className={`size-2 ${s.mark}`} />
                  {s.label}
                </li>
              ))}
            </ul>
          </div>

          {THEMES.map((theme) => (
            <section
              key={theme.id}
              id={theme.id}
              aria-labelledby={`${theme.id}-title`}
              data-page-part="theme"
              className="mt-[120px] scroll-mt-[100px]"
            >
              <Title lead={theme.lead} className="[&>span]:block">
                <span id={`${theme.id}-title`}>{theme.rest}</span>
              </Title>
              <p className="mt-4 text-[16px] leading-6 tracking-[-0.01em] text-[#7C7C7C] lg:ml-[102px] light:text-[#8A8A8A]">
                {theme.blurb}
              </p>
              {/* Dense, so a wide card never leaves a hole behind it. */}
              <ul className="mt-10 grid grid-flow-row-dense gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {theme.items.map((item) => (
                  <Card key={item.title} item={item} />
                ))}
              </ul>
            </section>
          ))}

          <section
            aria-labelledby="ideas-title"
            data-page-part="ideas"
            className="mt-[120px] flex flex-col gap-6 rounded-[8px] border border-white/15 bg-white/[0.03] p-8 sm:flex-row sm:items-center sm:justify-between light:border-black/10 light:bg-black/[0.02]"
          >
            <div className="max-w-[480px] space-y-2">
              <h2 id="ideas-title" className="font-sans text-[22px] leading-7 tracking-[-0.02em] text-white light:text-[#0A0A0A]">
                What should we build next?
              </h2>
              <p className="text-[15px] leading-6 tracking-[-0.01em] text-pretty text-[#A1A1A1] light:text-[#5C5C5C]">
                Help shape the roadmap. Tell us what you want Carbon to do for you and your agents.
              </p>
            </div>
            <a
              href={`${REPO}/issues/new`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-10 shrink-0 items-center justify-center self-start rounded-[8px] bg-white px-4 text-[14px] font-medium text-[#0A0A0A] shadow-[inset_0_-1px_0_rgb(0_0_0/24%),0_2px_4px_rgb(0_0_0/16%)] transition-transform active:scale-[0.96] sm:self-auto light:bg-[#0A0A0A] light:text-white"
            >
              Share an idea
            </a>
          </section>
        </div>
      </main>
      <MarketingFooter />
    </div>
  );
}
