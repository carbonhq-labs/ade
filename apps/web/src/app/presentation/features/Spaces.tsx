"use client";

import { useState } from "react";
import { ArrowLeft, Clapperboard, ChevronDown, FileText, Folder, Image as ImageIcon, LayoutGrid, LayoutList, Plus, Presentation, Search, Star, Table2 } from "lucide-react";

import { Keys } from "@/components/app/Sidebar";
import { ItemTab, AddTab } from "@/components/app/Tabs";
import { cx } from "@/components/app/Window";
import { LinearGlyph } from "@/components/LinearGlyph";
import { FeatureWindow, NavHeading, NavRow, type Navigate } from "./FeatureWindow";

type Kind = "page" | "slides" | "image" | "video";
type Doc = { id: string; title: string; kind: Kind; source: string; activity: string; favorite: boolean; recent: boolean; body: string[] };

const DOCS: Doc[] = [
  { id: "launch", title: "Spaces launch plan", kind: "page", source: "carbon", activity: "3h", favorite: true, recent: true,
    body: ["Ship Spaces in the next desktop release, with Pages, Slides and Videos in one list.", "Assets: the walkthrough video, three screenshots, the changelog entry.", "Ask the release agent to draft the notes from this page."] },
  { id: "checklist", title: "Release checklist", kind: "page", source: "carbon", activity: "17h", favorite: false, recent: true,
    body: ["Build the desktop app for both architectures.", "Check the release notes, then publish the beta feed.", "Download the DMG from carbonhq.sh and open it once."] },
  { id: "deck", title: "Pilot briefing", kind: "slides", source: "carbon", activity: "1d", favorite: true, recent: true,
    body: ["Six slides: the pilot, what we measured, what changed, next steps.", "Present it from Spaces, or export it to PowerPoint."] },
  { id: "interviews", title: "Homepage interview notes", kind: "page", source: "—", activity: "2d", favorite: false, recent: false,
    body: ["Visitors want to see coding, design and project work in one window.", "Most found the download in under ten seconds."] },
  { id: "walkthrough", title: "Spaces walkthrough", kind: "video", source: "carbon", activity: "2d", favorite: false, recent: false,
    body: ["A 40-second recording from the session browser, trimmed in Spaces."] },
  { id: "pricing", title: "Pricing page copy", kind: "page", source: "site", activity: "Nov 10", favorite: false, recent: false,
    body: ["Carbon is free and open source, and works with the agent subscriptions you already have."] },
  { id: "hero", title: "Hero artwork", kind: "image", source: "site", activity: "Nov 9", favorite: false, recent: false,
    body: ["The carbon molecule, in halftone, at 2x for the homepage."] },
];

const KIND_ICON = { page: FileText, slides: Presentation, image: ImageIcon, video: Clapperboard } as const;
const SECTIONS = [
  { id: "all", label: "All", icon: Table2 },
  { id: "page", label: "Pages", icon: FileText },
  { id: "slides", label: "Slides", icon: Presentation },
  { id: "image", label: "Images", icon: ImageIcon },
  { id: "video", label: "Videos", icon: Clapperboard },
] as const;
type Section = (typeof SECTIONS)[number]["id"];
type Filter = "All" | "Favorites" | "Recently edited";

/// Spaces: documents that live beside the projects, not inside a session.
export function SpacesFeature({ onNavigate }: { onNavigate: Navigate }) {
  const [section, setSection] = useState<Section>("all");
  const [filter, setFilter] = useState<Filter>("All");
  const [picked, setPicked] = useState<string[]>([]);
  const [open, setOpen] = useState<Doc>();
  const [favorites, setFavorites] = useState(() => new Set(DOCS.filter((doc) => doc.favorite).map((doc) => doc.id)));
  const label = SECTIONS.find((item) => item.id === section)!.label;
  const shown = DOCS.filter((doc) => (section === "all" || doc.kind === section)
    && (filter !== "Favorites" || favorites.has(doc.id)) && (filter !== "Recently edited" || doc.recent));
  const go = (next: Section) => { setSection(next); setOpen(undefined); setPicked([]); };
  const toggle = (id: string) => setPicked((list) => list.includes(id) ? list.filter((item) => item !== id) : [...list, id]);
  const star = (id: string) => setFavorites((set) => { const next = new Set(set); if (next.has(id)) next.delete(id); else next.add(id); return next; });

  return (
    <FeatureWindow place="spaces" onNavigate={onNavigate}
      tabs={<>
        <ItemTab icon={<Table2 className="size-3.5 shrink-0 text-muted-foreground" />} label={label} active={!open} onClick={() => setOpen(undefined)} />
        {open && <ItemTab icon={<FileText className="size-3.5 shrink-0 text-muted-foreground" />} label={open.title} active />}
        <AddTab />
      </>}
      sidebar={
        <aside aria-label="Spaces" className="flex w-60 flex-col gap-px px-2 pt-3">
          <NavRow icon={<Plus />} label="New Page" trailing={<Keys caps={["⌘", "Shift", "P"]} />} />
          <NavRow icon={<Search />} label="Search" trailing={<Keys caps={["⌘", "F"]} />} />
          <div className="h-3" />
          {SECTIONS.map((item) => <NavRow key={item.id} icon={<item.icon />} label={item.label} active={!open && section === item.id} onClick={() => go(item.id)} />)}
          <NavRow icon={<LinearGlyph className="size-3.5" />} label="Linear" />
          <NavHeading>Recents</NavHeading>
          {DOCS.filter((doc) => doc.recent).map((doc) => {
            const Icon = KIND_ICON[doc.kind];
            return <NavRow key={doc.id} icon={<Icon />} label={doc.title} active={open?.id === doc.id} onClick={() => setOpen(doc)} />;
          })}
          <NavHeading>Projects</NavHeading>
          <NavRow icon={<Folder />} label="carbon" />
          <NavRow icon={<Folder />} label="site" />
        </aside>
      }
      main={open ? (
        <article className="min-h-0 flex-1 overflow-hidden px-16 py-12">
          <div className="mx-auto max-w-2xl">
            <button type="button" onClick={() => setOpen(undefined)} className="mb-8 flex items-center gap-1.5 rounded-md px-2 py-1 text-ui text-muted-foreground hover:bg-accent hover:text-foreground">
              <ArrowLeft className="size-3.5" /> {label}
            </button>
            <p className="mb-2 text-ui text-muted-foreground">{open.source === "—" ? "No project" : open.source} · edited {open.activity} ago</p>
            <h2 className="mb-6 text-3xl font-semibold tracking-tight">{open.title}</h2>
            <div className="flex flex-col gap-4 text-chat leading-relaxed text-foreground/85">
              {open.body.map((line) => <p key={line}>{line}</p>)}
            </div>
            <p className="mt-10 rounded-lg border border-border px-4 py-3 text-ui text-muted-foreground">
              Agents read and edit this page with <code className="font-mono text-code">carbon pages</code>, and every save is kept in its history.
            </p>
          </div>
        </article>
      ) : (
        <section className="min-h-0 flex-1 overflow-hidden px-20 pt-10">
          <header className="mb-6 flex items-center justify-between">
            <h2 className="text-xl font-semibold">{label}</h2>
            <span className="flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-ui font-medium text-primary-foreground shadow-sm"><Plus className="size-3.5" />Create<ChevronDown className="size-3.5" /></span>
          </header>
          <div className="mb-4 flex items-center justify-between">
            <div role="tablist" aria-label="Filter" className="flex gap-1">
              {(["All", "Favorites", "Recently edited"] as const).map((name) => (
                <button key={name} type="button" role="tab" aria-selected={filter === name} onClick={() => setFilter(name)}
                  className={cx("h-7 rounded-md px-2.5 text-ui", filter === name ? "bg-sidebar-accent text-foreground" : "text-muted-foreground hover:text-foreground")}>{name}</button>
              ))}
            </div>
            <span className="flex gap-0.5 rounded-md bg-muted/40 p-0.5 text-muted-foreground"><span className="rounded bg-sidebar-accent p-1 text-foreground"><LayoutList className="size-3.5" /></span><span className="p-1"><LayoutGrid className="size-3.5" /></span></span>
          </div>
          {picked.length > 0 && (
            <div role="status" className="mb-2 flex h-9 items-center gap-3 rounded-lg bg-sidebar-accent px-3 text-ui">
              <span className="font-medium">{picked.length} selected</span>
              <span className="text-muted-foreground">Move to Trash · Add to project</span>
              <button type="button" onClick={() => setPicked([])} className="ml-auto text-muted-foreground hover:text-foreground">Clear</button>
            </div>
          )}
          <div className="grid grid-cols-[28px_minmax(0,1fr)_180px_120px] items-center border-b border-border pb-2 text-ui text-muted-foreground">
            <span /><span>Name</span><span>Source</span><span>Last activity</span>
          </div>
          {shown.map((doc) => {
            const Icon = KIND_ICON[doc.kind];
            const checked = picked.includes(doc.id);
            return (
              <div key={doc.id} className={cx("group grid h-13 grid-cols-[28px_minmax(0,1fr)_180px_120px] items-center border-b border-border text-ui", checked && "bg-sidebar-accent/40")}>
                <input type="checkbox" aria-label={`Select ${doc.title}`} checked={checked} onChange={() => toggle(doc.id)} className="size-3.5 accent-[#4f8fe8]" />
                <span className="flex min-w-0 items-center gap-3">
                  <span className="grid size-8 shrink-0 place-items-center rounded-md border border-border text-muted-foreground"><Icon className="size-4" /></span>
                  <button type="button" onClick={() => setOpen(doc)} className="truncate text-left hover:underline">{doc.title}</button>
                  <button type="button" aria-label={favorites.has(doc.id) ? `Unfavorite ${doc.title}` : `Favorite ${doc.title}`} aria-pressed={favorites.has(doc.id)} onClick={() => star(doc.id)}
                    className={cx("shrink-0", favorites.has(doc.id) ? "text-foreground" : "text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100")}>
                    <Star className={cx("size-3.5", favorites.has(doc.id) && "fill-current")} />
                  </button>
                </span>
                <span className="text-muted-foreground">{doc.source}</span>
                <span className="text-muted-foreground">{doc.activity}</span>
              </div>
            );
          })}
          {!shown.length && <p className="py-10 text-center text-ui text-muted-foreground">Nothing here yet.</p>}
        </section>
      )}
    />
  );
}
